/**
 * F2 — Buddy-ring and rubber-stamp detection.
 *
 * These are WARNINGS, never blocks: two colleagues approving each other is
 * sometimes legitimate (small teams). VaultGate surfaces the pattern so a
 * manager or auditor can judge it.
 *
 * Everything here is computed from the receipt chain, so it is based on
 * tamper-proof history rather than on data someone could quietly edit.
 */
import { kvs } from '@forge/kvs';
import { daysSince } from '../rules/util.js';
import { loadAllReceipts } from '../record/receipts.js';

/**
 * Find pairs of people who approve each other's work.
 *
 * "A approved B" means: A was the approver on a receipt whose work owner
 * (assignee, or creator when unassigned) was B.
 *
 * @param {Array} receipts  receipts from the chain
 * @param {{buddyMinApprovals:number, buddyWindowDays:number}} config
 * @returns {Array<{a, b, aApprovedB, bApprovedA, issues}>}
 */
export function findBuddyRings(receipts, config, now = new Date()) {
  const recent = receipts.filter((r) => r.kind !== 'CONFIG_CHANGE' && r.kind !== 'BYPASS' && r.kind !== 'SELF_TEST' && r.kind !== 'REDACTION' && r.approvedAt && daysSince(r.approvedAt, now) <= config.buddyWindowDays);
  const counts = new Map(); // "approver|owner" -> { n, issues }
  for (const r of recent) {
    if (!r.approverId || !r.ownerId || r.approverId === r.ownerId) continue;
    const key = `${r.approverId}|${r.ownerId}`;
    const entry = counts.get(key) || { n: 0, issues: [] };
    entry.n += 1;
    entry.issues.push(r.issueKey);
    counts.set(key, entry);
  }
  const rings = [];
  const seen = new Set();
  for (const [key, ab] of counts) {
    const [a, b] = key.split('|');
    const pairId = [a, b].sort().join('|');
    if (seen.has(pairId)) continue;
    const ba = counts.get(`${b}|${a}`);
    if (ba && ab.n >= config.buddyMinApprovals && ba.n >= config.buddyMinApprovals) {
      seen.add(pairId);
      rings.push({ a, b, aApprovedB: ab.n, bApprovedA: ba.n, issues: [...ab.issues, ...ba.issues] });
    }
  }
  return rings;
}

/** Receipts whose approval was flagged as suspiciously fast. */
export function findRubberStamps(receipts) {
  return receipts
    .filter((r) => (r.warnings || []).some((w) => w.rule === 'RS-1'))
    .map((r) => ({
      seq: r.seq,
      issueKey: r.issueKey,
      approverId: r.approverId,
      seconds: r.warnings.find((w) => w.rule === 'RS-1').seconds,
      approvedAt: r.approvedAt,
    }));
}

/** Is the (approver, owner) pair of this release part of a buddy ring? */
export function ringForPair(rings, approverId, ownerId) {
  return rings.find((ring) => (ring.a === approverId && ring.b === ownerId) || (ring.a === ownerId && ring.b === approverId)) || null;
}

/**
 * Buddy rings for the issue panel, without reading every receipt on every
 * ticket view. The result is cached and rebuilt only when it could have
 * changed: a new receipt was written (chain head moved), the buddy-ring
 * settings changed, or a new day started (rings use a time window).
 */
export async function getBuddyRingsCached(config, now = new Date()) {
  const head = (await kvs.get('chain:head')) || { seq: 0 };
  const stamp = [head.seq, config.buddyMinApprovals, config.buddyWindowDays, now.toISOString().slice(0, 10)].join('|');
  const cached = await kvs.get('rings-cache');
  if (cached?.stamp === stamp) return cached.rings;
  const rings = findBuddyRings(await loadAllReceipts(), config, now);
  await kvs.set('rings-cache', { stamp, rings });
  return rings;
}
