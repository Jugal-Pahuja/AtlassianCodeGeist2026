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
import { daysSince } from './util.js';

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
  const recent = receipts.filter((r) => r.kind !== 'CONFIG_CHANGE' && r.kind !== 'BYPASS' && r.approvedAt && daysSince(r.approvedAt, now) <= config.buddyWindowDays);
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
