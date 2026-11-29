'use strict';

/**
 * Fuel card low-balance alerts (in-app notifications).
 *
 * A card is "low" when its balance (recharges minus everything paid on it)
 * falls at or below `fuel_cards.min_balance`. Notifications target Transport
 * Heads, Super Administrators and Senior Management, and are de-duplicated per
 * user per card within a 24-hour window. Nothing is sent by email.
 */

const { notify } = require('../util');

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function cardBalance(db, cardId) {
  const recharged = db
    .prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM fuel_card_recharges WHERE card_id = ? AND deleted_at IS NULL')
    .get(cardId).n;
  const spent = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM fleet_vehicle_expenses WHERE fuel_card_id = ? AND payment_method = 'fuel_card' AND deleted_at IS NULL")
    .get(cardId).n;
  return round2((Number(recharged) || 0) - (Number(spent) || 0));
}

function fuelRecipientIds(db) {
  const ids = new Set();
  const add = (sql, params = []) => {
    try {
      for (const row of db.prepare(sql).all(...params)) ids.add(Number(row.id));
    } catch { /* table or column not present */ }
  };
  add(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.code = 'transport_head' AND u.status = 'Active'`);
  add(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.code = 'super_admin' AND u.status = 'Active'`);
  add(`SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
       WHERE r.code = 'senior_management' AND u.status = 'Active'`);
  return [...ids];
}

function alreadyNotified(db, userId, title, link) {
  const row = db
    .prepare(`SELECT 1 FROM notifications WHERE user_id = ? AND title = ? AND link = ? AND created_at >= datetime('now', '-1 day')`)
    .get(userId, title, link);
  return !!row;
}

function fuelCardBalanceAlerts(db) {
  const cards = db
    .prepare('SELECT * FROM fuel_cards WHERE deleted_at IS NULL AND status = ?')
    .all('active');
  const recipients = fuelRecipientIds(db);
  let count = 0;
  for (const card of cards) {
    const min = round2(Number(card.min_balance) || 0);
    if (min <= 0) continue;
    const balance = cardBalance(db, card.id);
    if (balance > min) continue;
    const label = `${card.provider} ···${card.card_last4}`;
    const title = `Fuel card low balance: ${label}`;
    const link = `/fleet/fuel-cards/${card.id}`;
    const message = `${label} balance is ${balance.toFixed(2)}, at or below the minimum ${min.toFixed(2)}. Recharge the card.`;
    const ids = recipients.filter((id) => !alreadyNotified(db, id, title, link));
    notify(ids, title, message, link);
    count += ids.length;
  }
  return count;
}

module.exports = { fuelCardBalanceAlerts, cardBalance, fuelRecipientIds };
