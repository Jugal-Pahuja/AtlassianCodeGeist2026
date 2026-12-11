/**
 * Settings lists edited as rows on the admin page, converted to and from
 * the shape VaultGate stores. Plain JavaScript (no UI), so it is unit-tested.
 *
 * Each editor row has a stable `_k` so React keeps the right row when one is
 * removed. Dates are typed as "YYYY-MM-DD HH:MM" and treated as UTC unless a
 * timezone is given.
 */

/** A small row id so React keeps each editable row stable. */
export const rowKey = () => `r${Math.random().toString(36).slice(2, 9)}`;

export const isoToInput = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) : '');
export const inputToIso = (text) => {
  const t = String(text || '').trim();
  if (!t) return '';
  const d = new Date(/Z|[+-]\d\d:?\d\d$/.test(t) ? t.replace(' ', 'T') : `${t.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? t : d.toISOString();
};
export const toRows = {
  standardChanges: (list) => (list || []).map((t) => ({ _k: rowKey(), id: t.id || '', name: t.name || '', maxRisk: t.maxRisk || 'LOW', description: t.description || '' })),
  codeIdentities: (list) => (list || []).map((x) => ({ _k: rowKey(), accountId: x.accountId || '', name: x.name || '', idsText: (x.ids || []).join(', ') })),
  freezeWindows: (list) => (list || []).map((w) => ({ _k: rowKey(), name: w.name || '', start: isoToInput(w.start), end: isoToInput(w.end) })),
  freezeMonthDays: (list) => (list || []).map((w) => ({ _k: rowKey(), name: w.name || '', daysText: (w.days || []).join(', ') })),
};
/**
 * Rows back to the stored shape. Every row is checked here and a clear error
 * is thrown for the first problem, so a typo can never be dropped silently
 * (the server would otherwise reject the whole list and keep the old one).
 */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const IDENTITY_RE = /^(github|gitlab|bitbucket|azure|git|email):.+$/;
const filled = (rows, ...keys) => (rows || []).filter((r) => keys.some((k) => String(r[k] ?? '').trim()));

export const fromRows = {
  standardChanges: (rows) => filled(rows, 'id', 'name').map((r) => {
    const id = String(r.id || '').trim().toLowerCase();
    const name = String(r.name || '').trim();
    if (!ID_RE.test(id)) throw new Error(`Standard-change template "${name || id}": the id must be lowercase letters, digits or "-" (for example "copy").`);
    if (!name) throw new Error(`Standard-change template "${id}": give it a name.`);
    return { id, name, maxRisk: r.maxRisk === 'MEDIUM' ? 'MEDIUM' : 'LOW', description: r.description || '' };
  }),
  codeIdentities: (rows) => filled(rows, 'accountId', 'idsText').map((r) => {
    const ids = String(r.idsText || '').split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!r.accountId) throw new Error(`Code identity map: pick the Jira user for "${ids.join(', ') || 'a row'}".`);
    if (!ids.length) throw new Error('Code identity map: every person needs at least one code identity, e.g. github:login.');
    const bad = ids.find((x) => !IDENTITY_RE.test(x));
    if (bad) throw new Error(`Code identity map: "${bad}" must start with github:, gitlab:, bitbucket:, azure:, git: or email:.`);
    return { accountId: r.accountId, name: r.name || '', ids };
  }),
  freezeWindows: (rows) => filled(rows, 'name', 'start', 'end').map((r) => {
    const name = String(r.name || '').trim();
    const start = inputToIso(r.start);
    const end = inputToIso(r.end);
    if (!name) throw new Error('Freeze window: give it a name.');
    if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) throw new Error(`Freeze window "${name}": start and end must look like 2026-12-30 18:30.`);
    if (Date.parse(end) <= Date.parse(start)) throw new Error(`Freeze window "${name}": the end must be after the start.`);
    return { name, start, end };
  }),
  freezeMonthDays: (rows) => filled(rows, 'name', 'daysText').map((r) => {
    const name = String(r.name || '').trim();
    const tokens = String(r.daysText || '').split(/[,\s]+/).filter(Boolean);
    const days = tokens.map(Number);
    if (!name) throw new Error('Monthly freeze: give it a name.');
    if (!days.length || days.some((n) => !Number.isInteger(n) || n < 1 || n > 31)) throw new Error(`Monthly freeze "${name}": days must be numbers from 1 to 31, e.g. 1, 30.`);
    return { name, days };
  }),
};
