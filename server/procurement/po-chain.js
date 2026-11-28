'use strict';

/**
 * A purchase order and its amendments (A1, A2...) form one chain.
 * Lists, counts and totals must show the chain once: the original row stands
 * for the PO, and its figures come from the latest issued amendment.
 * The amendment rows stay in the database for audit and are reachable from
 * the original PO's Amendments card.
 */

const CURRENT_PO_FILTER = 'p.amendment_of_po_id IS NULL';

function latestIssuedAmendmentValue(column, alias = 'p') {
  if (!/^[a-z_]+$/.test(column)) throw new Error(`Invalid column: ${column}`);
  return `COALESCE((SELECT a.${column} FROM purchase_orders a
      WHERE a.amendment_of_po_id = ${alias}.id AND a.status IN ('issued', 'partially_received') AND a.deleted_at IS NULL
      ORDER BY CAST(SUBSTR(a.amendment_no, 2) AS INTEGER) DESC, a.id DESC LIMIT 1), ${alias}.${column})`;
}

module.exports = { CURRENT_PO_FILTER, latestIssuedAmendmentValue };
