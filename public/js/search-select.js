/* Searchable dropdowns.
 *
 * Native <select> type-ahead only matches from the first letter, which makes
 * a long item, vendor or employee list painful to use. This module upgrades
 * those selects to a combobox that filters on any word anywhere in the option
 * text. The native select stays in the DOM (hidden) so form values, change
 * events, quick-add buttons and existing page bindings keep working unchanged.
 */
import { esc } from './ui.js';

const FORCE_SELECTOR = [
  'select[data-item]',
  'select[data-component-item]',
  'select[data-vendor]',
  'select[data-employee]',
  'select[data-po]',
  'select[data-grn]',
  'select[data-requisition]',
  'select[name="itemId"]',
  'select[name="vendorId"]',
  'select[name="employeeId"]',
  'select[name="custodianEmployeeId"]',
  'select[name="poId"]',
  'select[name="grnId"]',
  'select[name="requisitionId"]',
  'select[name="comparativeStatementId"]',
].join(',');

const MIN_OPTIONS = 7;
const MAX_RESULTS = 500;
let observer = null;
const openContexts = new Set();

function optionText(option) {
  return String(option.textContent || '').replace(/\s+/g, ' ').trim();
}

function selectedLabel(select) {
  const option = select.selectedOptions && select.selectedOptions[0];
  return option ? optionText(option) : '';
}

function qualifies(select) {
  if (!select || select.tagName !== 'SELECT') return false;
  if (select.dataset.ssDone === '1') return false;
  if (select.multiple || Number(select.size) > 1) return false;
  if (select.closest('[data-ss]')) return false;
  const count = select.options ? select.options.length : 0;
  if (count === 0) return false;
  if (select.matches(FORCE_SELECTOR)) return true;
  return count >= MIN_OPTIONS;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function highlight(text, tokens) {
  if (!tokens.length) return esc(text);
  const pattern = tokens.map(escapeRegex).filter(Boolean).sort((a, b) => b.length - a.length).join('|');
  if (!pattern) return esc(text);
  const re = new RegExp(`(${pattern})`, 'ig');
  return String(text)
    .split(re)
    .map((part) => (tokens.some((token) => token.toLowerCase() === part.toLowerCase()) ? `<mark>${esc(part)}</mark>` : esc(part)))
    .join('');
}

function positionPanel(ctx) {
  if (!ctx.panel) return;
  const rect = ctx.input.getBoundingClientRect();
  const viewport = window.innerHeight || document.documentElement.clientHeight;
  const below = viewport - rect.bottom - 10;
  const above = rect.top - 10;
  const useAbove = below < 180 && above > below;
  const width = Math.min(Math.max(rect.width, 220), window.innerWidth - 16);
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  ctx.panel.style.left = `${left}px`;
  ctx.panel.style.width = `${width}px`;
  if (useAbove) {
    ctx.panel.style.top = 'auto';
    ctx.panel.style.bottom = `${Math.max(8, viewport - rect.top + 4)}px`;
    ctx.panel.style.maxHeight = `${Math.min(300, Math.max(140, above))}px`;
  } else {
    ctx.panel.style.top = `${rect.bottom + 4}px`;
    ctx.panel.style.bottom = 'auto';
    ctx.panel.style.maxHeight = `${Math.min(300, Math.max(140, below))}px`;
  }
}

function moveActive(ctx, delta) {
  if (!ctx.filtered.length) return;
  const next = ctx.active < 0
    ? (delta > 0 ? 0 : ctx.filtered.length - 1)
    : Math.min(ctx.filtered.length - 1, Math.max(0, ctx.active + delta));
  ctx.active = next;
  ctx.list.querySelectorAll('.ss-opt').forEach((el, index) => {
    el.classList.toggle('is-active', index === next);
  });
  const activeEl = ctx.list.querySelector('.ss-opt.is-active');
  activeEl?.scrollIntoView({ block: 'nearest' });
}

function renderOptions(ctx) {
  const tokens = ctx.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const options = [...ctx.select.options];
  ctx.filtered = [];
  const rows = [];
  for (const option of options) {
    if (rows.length >= MAX_RESULTS) break;
    if (option.disabled) continue;
    const text = optionText(option);
    if (tokens.length && !tokens.every((token) => text.toLowerCase().includes(token))) continue;
    const index = option.index;
    const isSelected = index === ctx.select.selectedIndex;
    ctx.filtered.push({ index, option });
    rows.push(`<button type="button" class="ss-opt${isSelected ? ' is-selected' : ''}" data-ss-index="${ctx.filtered.length - 1}" role="option" aria-selected="${isSelected}">${highlight(text || option.value, tokens)}</button>`);
  }
  if (!rows.length) {
    ctx.filtered = [];
    ctx.list.innerHTML = '<div class="ss-empty">No matching options</div>';
  } else {
    ctx.list.innerHTML = rows.join('');
  }
  if (ctx.active >= ctx.filtered.length) ctx.active = ctx.filtered.length - 1;
  if (ctx.active >= 0) {
    ctx.list.querySelectorAll('.ss-opt')[ctx.active]?.classList.add('is-active');
  }
}

function ensurePanel(ctx) {
  if (ctx.panel) return;
  ctx.panel = document.createElement('div');
  ctx.panel.className = 'ss-panel';
  ctx.panel.style.display = 'none';
  ctx.panel.innerHTML = `<div class="ss-options" role="listbox"></div>`;
  ctx.list = ctx.panel.querySelector('.ss-options');
  ctx.panel.addEventListener('pointerdown', (event) => event.preventDefault());
  ctx.panel.addEventListener('click', (event) => {
    const row = event.target.closest('[data-ss-index]');
    if (!row) return;
    event.preventDefault();
    choose(ctx, ctx.filtered[Number(row.dataset.ssIndex)]);
  });
  document.body.appendChild(ctx.panel);
}

function open(ctx) {
  if (ctx.open || ctx.input.disabled) return;
  syncState(ctx);
  ensurePanel(ctx);
  ctx.open = true;
  ctx.query = '';
  ctx.active = -1;
  ctx.input.setAttribute('aria-expanded', 'true');
  positionPanel(ctx);
  renderOptions(ctx);
  ctx.panel.hidden = false;
  ctx.panel.style.display = '';
  const selectedRow = ctx.list.querySelector('.ss-opt.is-selected');
  selectedRow?.scrollIntoView({ block: 'nearest' });
  ctx.onDocPointer = (event) => {
    if (ctx.wrap.contains(event.target) || (ctx.panel && ctx.panel.contains(event.target))) return;
    close(ctx);
  };
  ctx.onScroll = (event) => {
    if (ctx.panel && ctx.panel.contains(event.target)) return;
    if (!ctx.wrap.isConnected) return close(ctx);
    positionPanel(ctx);
  };
  ctx.onResize = () => close(ctx);
  document.addEventListener('pointerdown', ctx.onDocPointer, true);
  window.addEventListener('scroll', ctx.onScroll, true);
  window.addEventListener('resize', ctx.onResize);
  openContexts.add(ctx);
}

function close(ctx, keepQuery = false) {
  if (!ctx.open) {
    if (!keepQuery) ctx.input.value = selectedLabel(ctx.select);
    return;
  }
  ctx.open = false;
  ctx.query = '';
  ctx.active = -1;
  ctx.input.setAttribute('aria-expanded', 'false');
  if (ctx.panel) {
    ctx.panel.remove();
    ctx.panel = null;
    ctx.list = null;
  }
  if (!keepQuery) ctx.input.value = selectedLabel(ctx.select);
  ctx.input.setCustomValidity('');
  document.removeEventListener('pointerdown', ctx.onDocPointer, true);
  window.removeEventListener('scroll', ctx.onScroll, true);
  window.removeEventListener('resize', ctx.onResize);
  openContexts.delete(ctx);
}

function choose(ctx, item) {
  if (!item) return;
  const select = ctx.select;
  if (select.selectedIndex !== item.index) {
    select.selectedIndex = item.index;
    ctx.input.value = selectedLabel(select);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  close(ctx, true);
  ctx.input.value = selectedLabel(select);
  syncState(ctx);
}

function syncState(ctx) {
  const select = ctx.select;
  ctx.input.disabled = select.disabled;
  if (ctx.required) {
    if (select.value === '') {
      ctx.input.required = true;
      if (!ctx.open) ctx.input.setCustomValidity('');
    } else {
      ctx.input.setCustomValidity('');
    }
  } else {
    ctx.input.required = false;
    ctx.input.setCustomValidity('');
  }
}

function build(ctx) {
  const select = ctx.select;
  const wrap = document.createElement('div');
  wrap.className = 'ss';
  wrap.dataset.ss = '';
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'input ss-input';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.placeholder = select.dataset.ssPlaceholder || 'Type to search\u2026';
  wrap.insertBefore(input, select);

  ctx.wrap = wrap;
  ctx.input = input;
  ctx.required = select.required;
  select.required = false;
  select.tabIndex = -1;
  select.dataset.ssDone = '1';
  select.setAttribute('aria-hidden', 'true');
  input.value = selectedLabel(select);

  input.addEventListener('focus', () => {
    if (!ctx.open) input.value = selectedLabel(select);
    open(ctx);
    try { input.select(); } catch { /* ignore */ }
  });
  input.addEventListener('click', () => open(ctx));
  input.addEventListener('input', () => {
    if (!ctx.open) open(ctx);
    ctx.query = input.value;
    ctx.active = -1;
    if (ctx.required && select.value === '') {
      input.setCustomValidity('Please choose an option from the list.');
    } else {
      input.setCustomValidity('');
    }
    renderOptions(ctx);
    positionPanel(ctx);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!ctx.open) open(ctx);
      moveActive(ctx, 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!ctx.open) open(ctx);
      moveActive(ctx, -1);
    } else if (event.key === 'Enter') {
      if (ctx.open && (ctx.active >= 0 || ctx.query.trim())) {
        event.preventDefault();
        choose(ctx, ctx.filtered[ctx.active >= 0 ? ctx.active : 0]);
      } else if (ctx.open) {
        close(ctx);
      }
    } else if (event.key === 'Escape') {
      if (ctx.open) {
        event.preventDefault();
        close(ctx);
      }
    } else if (event.key === 'Tab') {
      close(ctx);
    }
  });
  select.addEventListener('change', () => {
    if (!ctx.open) input.value = selectedLabel(select);
    syncState(ctx);
  });
  /* Keep programmatic focus working: focus the visible control instead. */
  select.focus = (options) => input.focus(options);
  select._ssCtx = ctx;
  select.form?.addEventListener('reset', () => {
    setTimeout(() => {
      input.value = selectedLabel(select);
      syncState(ctx);
    }, 0);
  });
  ctx.input.value = selectedLabel(select);
  syncState(ctx);
}

function enhance(select) {
  if (!qualifies(select)) return;
  const ctx = { select, open: false, query: '', active: -1, filtered: [], panel: null, list: null };
  build(ctx);
  select.dataset.ssEnhanced = '1';
}

function processNode(node) {
  if (!node) return;
  if (node.nodeType === 9 || node.nodeType === 11) {
    node.querySelectorAll?.('select').forEach(enhance);
    return;
  }
  if (node.nodeType !== 1) return;
  if (node.matches && node.matches('select')) {
    enhance(node);
    return;
  }
  if (node.matches && node.matches('option, optgroup')) {
    const select = node.closest('select');
    if (!select) return;
    if (select.dataset.ssDone === '1') {
      const ctx = select._ssCtx;
      if (ctx && !ctx.open) ctx.input.value = selectedLabel(select);
    } else {
      enhance(select);
    }
    return;
  }
  if (node.querySelectorAll) node.querySelectorAll('select').forEach(enhance);
}

/** Focus the visible search control for a native select (opens its shortlist). */
export function focusSelectControl(select) {
  if (!select) return false;
  if (!select._ssCtx && qualifies(select)) enhance(select);
  if (select._ssCtx) {
    const ctx = select._ssCtx;
    ctx.input.focus();
    if (!ctx.open) open(ctx);
    return true;
  }
  select.focus();
  return false;
}

/** Upgrade selects that are already in the page. */
export function attachSearchSelects(root = document) {
  processNode(root);
}

/** Watch every later render, modal and dynamically added line row. */
export function installSearchSelects() {
  if (observer) return;
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target) {
        const ctx = record.target._ssCtx;
        if (ctx && record.target.disabled) {
          close(ctx);
          ctx.input.disabled = true;
        } else if (ctx) {
          ctx.input.disabled = false;
        }
        continue;
      }
      for (const node of record.addedNodes) processNode(node);
      if (record.removedNodes.length && record.target && record.target.tagName === 'SELECT') {
        const ctx = record.target._ssCtx;
        if (ctx && !ctx.open) ctx.input.value = selectedLabel(record.target);
      }
    }
    /* Close a dropdown whose control left the page (page change, modal close). */
    for (const ctx of [...openContexts]) {
      if (!ctx.wrap.isConnected) close(ctx);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
}
