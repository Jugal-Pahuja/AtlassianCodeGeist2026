/**
 * Custom rule pack: a bank writes its own rules in a fixed template and
 * VaultGate enforces them.
 *
 * Guardrails (all enforced here, in fixed code; no AI reads the file):
 *   1. A fixed format ("vaultgate-rules/1"), parsed as JSON. Anything else is
 *      rejected; nothing is guessed.
 *   2. Only known rules are accepted. An unknown key is an error, not ignored.
 *   3. STRICTER ONLY. A rule may only tighten what the site already has
 *      (more approvers, shorter expiry, extra protected code, extra freezes,
 *      switches turned ON). A line that would weaken anything rejects the
 *      whole file and says which line.
 *   4. All or nothing. One error rejects the whole file.
 *   5. No people. Account ids (contractors, CAB members, approvers) are never
 *      taken from a file; they are picked in Settings.
 *   6. Hard locks are re-applied after merging and can never be changed.
 *   7. The result is a normal settings change: preview first, then a second
 *      admin approves it, and it is recorded in the receipt chain with the
 *      file's fingerprint (SHA-256).
 *
 * Pure (no storage, no API calls).
 */
import { createHash } from 'node:crypto';
import { enforceHardLocks } from '../rules/locks.js';

export const RULE_FILE_FORMAT = 'vaultgate-rules/1';
const MAX_BYTES = 20000;
const LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const SWITCHES = ['blockOnUnreadable', 'precheckBlocks', 'reopenOnDrift', 'requirePromise', 'requireReviewRoom', 'requireSecondAdmin'];
const RULE_KEYS = ['quorum', 'expiryDays', 'breakGlassReviewHours', 'depth', 'codeEvidenceMinRisk', 'protectedPaths', 'riskAreas', 'freezeMonthDays', 'freezeWindows', ...SWITCHES];

/** A ready-to-edit example, shown in the admin page. */
export const RULE_FILE_TEMPLATE = {
  format: RULE_FILE_FORMAT,
  name: 'Example Bank change policy 2027',
  description: 'Optional. What this policy is and who owns it.',
  rules: {
    quorum: { HIGH: 2, CRITICAL: 3 },
    expiryDays: 10,
    breakGlassReviewHours: 12,
    codeEvidenceMinRisk: 'MEDIUM',
    requirePromise: true,
    protectedPaths: [{ pattern: 'src/ledger/', rule: 'Ledger code: CRITICAL, security review needed.', minRisk: 'CRITICAL' }],
    riskAreas: [{ name: 'Trading', keywords: ['trade', 'order book'], weight: 2 }],
    freezeMonthDays: [{ name: 'Month-end close', days: [28, 29, 30, 31] }],
    freezeWindows: [{ name: 'Year-end freeze', start: '2027-12-20T00:00:00Z', end: '2028-01-03T00:00:00Z' }],
  },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

/**
 * Check a rule file against the current settings.
 * Returns { ok, errors[], name, sha256, next } where next is the merged,
 * hard-locked settings (only when ok).
 */
export function parseRuleFile(text, current) {
  const errors = [];
  const fail = () => ({ ok: false, errors });
  const raw = String(text ?? '');
  if (!raw.trim()) return { ok: false, errors: ['The file is empty. Paste the whole rule file.'] };
  if (Buffer.byteLength(raw, 'utf8') > MAX_BYTES) return { ok: false, errors: [`The file is too large (max ${MAX_BYTES / 1000} KB).`] };
  let doc;
  try { doc = JSON.parse(raw); } catch (error) { return { ok: false, errors: [`Not valid JSON: ${error.message}`] }; }
  if (!isObj(doc)) return { ok: false, errors: ['The file must be one JSON object, like the template.'] };

  for (const k of Object.keys(doc)) if (!['format', 'name', 'description', 'rules'].includes(k)) errors.push(`Unknown field "${k}". Allowed: format, name, description, rules.`);
  if (doc.format !== RULE_FILE_FORMAT) errors.push(`"format" must be "${RULE_FILE_FORMAT}".`);
  if (!str(doc.name, 80)) errors.push('"name" is required (up to 80 characters).');
  if (doc.description !== undefined && typeof doc.description !== 'string') errors.push('"description" must be text.');
  if (!isObj(doc.rules) || !Object.keys(doc.rules).length) errors.push('"rules" must be an object with at least one rule.');
  if (errors.length) return fail();

  const r = doc.rules;
  const next = { ...current };
  for (const k of Object.keys(r)) {
    if (!RULE_KEYS.includes(k)) errors.push(`rules.${k}: not a rule a file can set. Allowed: ${RULE_KEYS.join(', ')}.`);
  }
  const weaker = (path, now, want) => errors.push(`${path}: would weaken the current rule (now ${now}, file says ${want}). A rule file can only make rules stricter.`);

  if ('quorum' in r) {
    if (!isObj(r.quorum)) errors.push('rules.quorum must be an object like { "HIGH": 2 }.');
    else {
      const q = { ...current.quorum };
      for (const [level, n] of Object.entries(r.quorum)) {
        if (!LEVELS.includes(level)) errors.push(`rules.quorum.${level}: unknown risk level. Use ${LEVELS.join(', ')}.`);
        else if (!isInt(n, 1, 5)) errors.push(`rules.quorum.${level}: must be a whole number from 1 to 5.`);
        else if (n < current.quorum[level]) weaker(`rules.quorum.${level}`, current.quorum[level], n);
        else q[level] = n;
      }
      next.quorum = q;
    }
  }
  const tighterNumber = (key, min, max, lowerIsStricter) => {
    if (!(key in r)) return;
    const v = r[key];
    if (!isInt(v, min, max)) { errors.push(`rules.${key}: must be a whole number from ${min} to ${max}.`); return; }
    if (lowerIsStricter ? v > current[key] : v < current[key]) { weaker(`rules.${key}`, current[key], v); return; }
    next[key] = v;
  };
  tighterNumber('expiryDays', 1, 365, true);
  tighterNumber('breakGlassReviewHours', 1, 168, true);
  tighterNumber('depth', 1, 3, false);

  if ('codeEvidenceMinRisk' in r) {
    const v = r.codeEvidenceMinRisk;
    // From strictest to weakest; "NEVER" (no code evidence) can never be set by a file.
    const order = [...LEVELS, 'NEVER'];
    const now = order.includes(current.codeEvidenceMinRisk) ? current.codeEvidenceMinRisk : 'NEVER';
    if (!LEVELS.includes(v)) errors.push(`rules.codeEvidenceMinRisk: use ${LEVELS.join(', ')}.`);
    else if (order.indexOf(v) > order.indexOf(now)) weaker('rules.codeEvidenceMinRisk', now, v);
    else next.codeEvidenceMinRisk = v;
  }
  for (const key of SWITCHES) {
    if (!(key in r)) continue;
    if (r[key] !== true) errors.push(`rules.${key}: a rule file can only switch this ON (true). Turning rules off is done in Settings.`);
    else next[key] = true;
  }

  const listOf = (key, check) => {
    if (!(key in r)) return null;
    if (!Array.isArray(r[key]) || !r[key].length) { errors.push(`rules.${key} must be a non-empty list.`); return null; }
    const good = [];
    r[key].forEach((item, i) => { const e = check(item); if (e) errors.push(`rules.${key}[${i}]: ${e}`); else good.push(item); });
    return good;
  };

  const paths = listOf('protectedPaths', (p) => {
    if (!isObj(p)) return 'must be { "pattern", "rule", "minRisk" }.';
    if (!str(p.pattern, 200) || p.pattern.includes('..')) return '"pattern" must be a folder or file path like "src/ledger/".';
    if (!str(p.rule, 200)) return '"rule" must say what the rule is (up to 200 characters).';
    if (!LEVELS.includes(p.minRisk)) return `"minRisk" must be one of ${LEVELS.join(', ')}.`;
    const existing = current.protectedPaths.find((x) => x.pattern === p.pattern);
    if (existing && LEVELS.indexOf(p.minRisk) < LEVELS.indexOf(existing.minRisk || 'LOW')) return `would weaken "${p.pattern}" (now ${existing.minRisk}, file says ${p.minRisk}).`;
    return null;
  });
  if (paths) {
    const merged = current.protectedPaths.filter((x) => !paths.some((p) => p.pattern === x.pattern));
    next.protectedPaths = [...merged, ...paths.map((p) => ({ pattern: p.pattern.trim(), rule: p.rule.trim(), minRisk: p.minRisk }))];
  }

  const areas = listOf('riskAreas', (a) => {
    if (!isObj(a) || !str(a.name, 60)) return '"name" is required.';
    if (!Array.isArray(a.keywords) || !a.keywords.length || !a.keywords.every((k) => str(k, 60))) return '"keywords" must be a list of words.';
    if (!isInt(a.weight, 1, 5)) return '"weight" must be a whole number from 1 to 5.';
    const existing = current.riskAreas.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
    if (existing && a.weight < (Number(existing.weight) || 1)) return `would weaken "${a.name}" (weight now ${existing.weight}, file says ${a.weight}).`;
    return null;
  });
  if (areas) {
    const out = current.riskAreas.map((x) => {
      const a = areas.find((y) => y.name.toLowerCase() === x.name.toLowerCase());
      // Merging keeps every existing keyword, so nothing drops out of scope.
      return a ? { ...x, weight: a.weight, keywords: [...new Set([...x.keywords, ...a.keywords.map((k) => k.toLowerCase())])] } : x;
    });
    for (const a of areas) if (!out.some((x) => x.name.toLowerCase() === a.name.toLowerCase())) out.push({ name: a.name, keywords: a.keywords.map((k) => k.toLowerCase()), weight: a.weight });
    next.riskAreas = out;
  }

  const monthDays = listOf('freezeMonthDays', (w) => {
    if (!isObj(w) || !str(w.name, 60)) return '"name" is required.';
    if (!Array.isArray(w.days) || !w.days.length || !w.days.every((d) => isInt(d, 1, 31))) return '"days" must be days of the month (1–31).';
    return null;
  });
  if (monthDays) next.freezeMonthDays = [...current.freezeMonthDays, ...monthDays.filter((w) => !current.freezeMonthDays.some((x) => x.name === w.name)).map((w) => ({ name: w.name, days: [...new Set(w.days)] }))];

  const windows = listOf('freezeWindows', (w) => {
    if (!isObj(w) || !str(w.name, 60)) return '"name" is required.';
    const s = Date.parse(w.start); const e = Date.parse(w.end);
    if (Number.isNaN(s) || Number.isNaN(e)) return '"start" and "end" must be dates like 2027-12-20T00:00:00Z.';
    if (e <= s) return '"end" must be after "start".';
    return null;
  });
  if (windows) next.freezeWindows = [...current.freezeWindows, ...windows.filter((w) => !current.freezeWindows.some((x) => x.name === w.name && x.start === w.start)).map((w) => ({ name: w.name, start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() }))];

  if (errors.length) return fail();
  return { ok: true, errors: [], name: doc.name.trim(), sha256: createHash('sha256').update(raw, 'utf8').digest('hex'), next: enforceHardLocks(next) };
}
