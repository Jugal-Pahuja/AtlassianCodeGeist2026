/**
 * Personal data reporting (Atlassian's rule for apps that store account ids).
 *
 * VaultGate keeps Atlassian account ids (who wrote, who approved) in its
 * receipts and logs. Once a week it asks Atlassian which of those accounts
 * were CLOSED, and replaces each closed account's id with a placeholder
 * ("closed-account-3") everywhere in VaultGate's storage.
 *
 *   collectAccountIds(value)   find account ids in any stored value (pure)
 *   scrub(value, map)          replace ids in values AND object keys (pure)
 *   runPrivacyCheck()          the weekly job
 *
 * Receipts are fingerprinted, so they are cleaned in a way the chain can
 * still verify (see "Privacy removal" in receipts.js):
 *   1. a REDACTION receipt is appended FIRST, listing { seq, bodyHash } of
 *      every receipt that will be cleaned;
 *   2. then each receipt is rewritten with the cleaned contents, its
 *      original hash, and a `redaction` note pointing at step 1.
 * If the job stops between 1 and 2, the receipts not yet rewritten still
 * verify as they are, and the next run finishes the job.
 *
 * "updated" accounts need nothing: VaultGate stores only ids, no profile
 * details (names are looked up live when shown).
 */
import { kvs } from '@forge/kvs';
import { privacy } from '@forge/api';
import { appendReceipt, verifyChain, computeRedactedBodyHash } from './receipts.js';
import { padSeq } from '../rules/util.js';

// Atlassian account ids: "557058:<uuid>" style, or the older 24-hex style.
const NEW_ID = /^\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OLD_ID = /^[0-9a-f]{24}$/i;
const ID_IN_KEY = /\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/gi;
// Fields whose values are code/content fingerprints, never people.
const NOT_PEOPLE = /commit|sha|hash|seed|fingerprint/i;

const COUNTER_KEY = 'privacy:closed-count';
const LAST_RUN_KEY = 'privacy:last-run';
const PLACEHOLDER = /^closed-account-\d+$/;

export const isAccountId = (s) => typeof s === 'string' && (NEW_ID.test(s) || OLD_ID.test(s));

/** Every account id inside a stored value (strings and object keys). Pure. */
export function collectAccountIds(value, found = new Set(), field = '') {
  if (NOT_PEOPLE.test(field)) return found;
  if (typeof value === 'string') {
    if (isAccountId(value)) found.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectAccountIds(item, found, field);
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (!NOT_PEOPLE.test(k) && isAccountId(k)) found.add(k);
      collectAccountIds(v, found, k);
    }
  }
  return found;
}

/** Account ids inside a storage key, such as review:PAY-1:<id>. Pure. */
export function accountIdsInKey(key) {
  return (String(key).match(ID_IN_KEY) || []).filter(isAccountId);
}

const replaceIn = (text, map) => {
  let out = text;
  for (const [id, tag] of map) out = out.split(id).join(tag);
  return out;
};

/**
 * Replace every closed id (map: id -> placeholder) in strings and object
 * keys. Returns the same value when nothing changed. Pure.
 */
export function scrub(value, map) {
  if (!map.size) return value;
  if (typeof value === 'string') return replaceIn(value, map);
  if (Array.isArray(value)) return value.map((v) => scrub(v, map));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [replaceIn(k, map), scrub(v, map)]));
  }
  return value;
}

const mentions = (value, map) => {
  const text = JSON.stringify(value);
  for (const id of map.keys()) if (text.includes(id)) return true;
  return false;
};

/** Every stored entry (plain KVS keys, all pages). */
async function loadAllEntries() {
  const all = [];
  let cursor;
  for (let guard = 0; guard < 500; guard += 1) {
    let query = kvs.query().limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    all.push(...page.results);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return all;
}

/** Ask Atlassian about these accounts. Returns the ids that are closed. */
export async function findClosedAccounts(ids, now = new Date()) {
  if (!ids.length) return [];
  const updatedAt = now.toISOString();
  const closed = [];
  // One request at a time (90 accounts each), so a big site is not rate limited.
  for (let i = 0; i < ids.length; i += 90) {
    const updates = await privacy.reportPersonalData(ids.slice(i, i + 90).map((accountId) => ({ accountId, updatedAt })));
    closed.push(...(updates || []).filter((u) => u.status === 'closed').map((u) => u.accountId));
  }
  return closed;
}

/** Give each closed id a placeholder number that is never reused. */
async function placeholders(closedIds) {
  let next = (await kvs.get(COUNTER_KEY)) || 0;
  const map = new Map();
  for (const id of closedIds) {
    next += 1;
    map.set(id, `closed-account-${next}`);
  }
  await kvs.set(COUNTER_KEY, next);
  return map;
}

/** Clean the receipt chain (REDACTION record first, then the receipts). */
async function scrubReceipts(receiptEntries, map, now) {
  const targets = receiptEntries
    .map(({ value }) => value)
    .filter((r) => r && r.kind !== 'REDACTION' && mentions(r, map))
    .sort((a, b) => a.seq - b.seq);
  if (!targets.length) return 0;

  // Never touch a chain that is already broken: that needs a person to look.
  const chain = await verifyChain();
  if (!chain.ok) throw new Error(`Receipt chain is broken (${chain.reason}); closed accounts were not removed from receipts.`);

  const cleaned = targets.map((r) => {
    const { hash, redaction, ...body } = r;
    const next = { ...scrub(body, map), hash };
    return { receipt: next, bodyHash: computeRedactedBodyHash(next) };
  });

  // At most 200 receipts per record keeps each record small.
  let done = 0;
  for (let i = 0; i < cleaned.length; i += 200) {
    const batch = cleaned.slice(i, i + 200);
    const record = await appendReceipt({
      version: 1,
      kind: 'REDACTION',
      issueKey: 'VAULTGATE-PRIVACY',
      summary: `Closed Atlassian accounts removed from ${batch.length} receipt${batch.length === 1 ? '' : 's'}`,
      reason: 'Atlassian reported these accounts as closed (personal data reporting).',
      approvedAt: now.toISOString(),
      redacted: batch.map(({ receipt, bodyHash }) => ({ seq: receipt.seq, bodyHash })),
      evidence: { involved: [], pages: [], issues: [] },
      signoffs: [],
      warnings: [],
    }, { trackApproval: false });
    for (const { receipt, bodyHash } of batch) {
      await kvs.set(`receipt:${padSeq(receipt.seq)}`, { ...receipt, redaction: { recordSeq: record.seq, bodyHash, at: now.toISOString() } });
      done += 1;
    }
  }
  return done;
}

/** Clean every other stored entry; keys holding an id are moved to the placeholder key. */
async function scrubOtherEntries(entries, map) {
  let changed = 0;
  for (const { key, value: seen } of entries) {
    const newKey = replaceIn(key, map);
    if (newKey === key && !mentions(seen, map)) continue;
    // Re-read: the value may have changed since the scan.
    const value = await kvs.get(key);
    if (value === undefined) continue;
    const newValue = scrub(value, map);
    if (newKey !== key) {
      await kvs.set(newKey, newValue);
      await kvs.delete(key);
    } else {
      await kvs.set(key, newValue);
    }
    changed += 1;
  }
  return changed;
}

/**
 * The weekly job. Collects every account id VaultGate stores, reports them
 * to Atlassian, and removes the closed ones. Safe to run again: placeholders
 * are not account ids, so removed people are never reported twice.
 */
export async function runPrivacyCheck(now = new Date()) {
  const entries = await loadAllEntries();
  const ids = new Set();
  for (const { key, value } of entries) {
    if (key.startsWith('privacy:')) continue;
    accountIdsInKey(key).forEach((id) => ids.add(id));
    collectAccountIds(value, ids);
  }
  const reported = [...ids].filter((id) => !PLACEHOLDER.test(id));
  const closed = await findClosedAccounts(reported, now);

  let receipts = 0;
  let others = 0;
  if (closed.length) {
    const map = await placeholders(closed);
    const isReceipt = ({ key }) => key.startsWith('receipt:');
    receipts = await scrubReceipts(entries.filter(isReceipt), map, now);
    // demo-original:* are saved copies of receipts; clean them like any value.
    others = await scrubOtherEntries(entries.filter((e) => !isReceipt(e) && !e.key.startsWith('privacy:')), map);
  }
  const summary = { at: now.toISOString(), reported: reported.length, closed: closed.length, receiptsCleaned: receipts, entriesCleaned: others };
  await kvs.set(LAST_RUN_KEY, summary);
  return summary;
}
