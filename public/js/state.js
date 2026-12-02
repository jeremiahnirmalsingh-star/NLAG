export const state = {
  user: null,
  settings: {
    orgName: 'New Life AG Church',
    orgDepartment: 'Administration Department',
    currency: '\u20B9',
    reportFooter: '',
    publicBaseUrl: '',
    defaultGstRate: 18,
    defaultTransportGstRate: 18,
  },
  roles: [],
  departments: [],
  categories: [],
  units: [],
  memberUnitIds: [],
  currentUnitIds: [],
  pendingApprovals: 0,
  unread: 0,
};

/* Default organization unit used across forms when nothing else selects one. */
export const DEFAULT_UNIT_NAME = 'New Life Assembly of God Community';

export function defaultUnitId(units) {
  const list = Array.isArray(units) && units.length ? units : state.units;
  const wanted = String(DEFAULT_UNIT_NAME || '').trim().toLowerCase();
  const found = (list || []).find((u) => String(u.name || '').trim().toLowerCase() === wanted);
  if (found) return String(found.id);
  const fallback = (list || []).find((u) => Number(u.id) === 2);
  if (fallback) return String(fallback.id);
  return (list && list.length) ? String(list[0].id) : '';
}

const UNIT_KEY = 'abmdas.units';

export function unitStorageKey() {
  return state.user ? `${UNIT_KEY}.${state.user.id}` : UNIT_KEY;
}

export function setCurrentUnits(ids) {
  state.currentUnitIds = ids.map(Number);
  try {
    localStorage.setItem(unitStorageKey(), state.currentUnitIds.join(','));
  } catch {
    /* storage unavailable: the server default is used */
  }
}

export function memberUnits() {
  return state.units.filter((u) => u.active && state.memberUnitIds.includes(Number(u.id)));
}

export function can(permission) {
  const perms = (state.user && state.user.permissions) || [];
  return perms.includes('*') || perms.includes(permission);
}

export function canAny(list) {
  return list.some((p) => can(p));
}

export function applyBootstrap(data) {
  state.user = data.user;
  state.settings = data.settings || state.settings;
  state.roles = data.roles || [];
  state.departments = data.departments || [];
  state.categories = data.categories || [];
  state.units = data.units || [];
  state.memberUnitIds = data.memberUnitIds || [];
  let stored = [];
  try {
    stored = (localStorage.getItem(`${UNIT_KEY}.${data.user.id}`) || '')
      .split(',')
      .map(Number)
      .filter((id) => state.memberUnitIds.includes(id));
  } catch {
    stored = [];
  }
  state.currentUnitIds = stored.length ? stored : (data.currentUnitIds || []).map(Number);
  state.pendingApprovals = data.pendingApprovals || 0;
  state.unread = data.unreadNotifications || 0;
}
