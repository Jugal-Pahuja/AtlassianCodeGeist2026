/**
 * Review Room — "see exactly what you are approving".
 *
 * Background: in 2020 a bank wired about $900M instead of a $7.8M interest
 * payment. The payment had passed a "six-eyes" approval: different people
 * approved it, but nobody saw clearly what it would actually do. Different
 * people is not enough; the approver must be able to SEE the real change.
 *
 * The Review Room (in the issue panel) shows the approver, in one place,
 * everything they are about to approve: what happens on approval, the spec
 * changes since the last approved version, the ticket text, the code (pull
 * requests), risk and readiness, and who was involved.
 *
 * The approver is a professional and reviews as they see fit: no ticks, no
 * quizzes, no locks. VaultGate only keeps a quiet REVIEW RECORD: which
 * sections were opened, for which exact version of the work (fingerprint),
 * when, and an optional note. That record goes into the approval receipt.
 *
 * Patterns become OBSERVATIONS for auditors (never punishments):
 *   - approved without opening the Review Room
 *   - reviewed an earlier version of the work than the one approved
 *   - a very quick review for the risk level
 *
 * Banks that want it can switch on "requireReviewRoom" (off by default,
 * two-admin rule): then the Review Room must have been opened for the
 * current version before the approval goes through.
 */
import { diffLines } from 'diff';
import { kvs } from '@forge/kvs';
import { hashValue } from '../rules/util.js';

export const REVIEW_SECTIONS = ['summary', 'spec', 'ticket', 'code', 'risk', 'people'];
export const MAX_NOTE = 1000;

/* ================================ pure ================================ */

/**
 * Fingerprint of WHAT is being approved: the ticket content, each linked
 * doc version and each pull request. If any of these change, the
 * fingerprint changes and an earlier review no longer matches. Pure.
 */
export function reviewFingerprint(evidence) {
  return hashValue({
    ticket: evidence?.root?.contentHash || null,
    pages: (evidence?.pages || []).filter((p) => p.ok).map((p) => [p.id, p.version]).sort(),
    code: (evidence?.code?.prs || []).map((p) => [p.ref, p.mergeSha || null, p.attestationHash || null]).sort(),
  });
}

/** Line diff of two texts, keeping 2 lines of context around changes. Pure. */
export function textDiff(before, after, maxLines = 200) {
  const parts = diffLines(`${before || ''}\n`, `${after || ''}\n`);
  const lines = [];
  for (const part of parts) {
    const kind = part.added ? 'added' : part.removed ? 'removed' : 'same';
    for (const line of part.value.split('\n').filter((l) => l.length)) lines.push({ kind, text: line });
  }
  const keep = new Set();
  lines.forEach((l, i) => {
    if (l.kind !== 'same') for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 2); j += 1) keep.add(j);
  });
  return {
    lines: lines.filter((_, i) => keep.has(i)).slice(0, maxLines),
    added: lines.filter((l) => l.kind === 'added').length,
    removed: lines.filter((l) => l.kind === 'removed').length,
  };
}

/**
 * Short, receipt-ready summary of one person's review record. Pure.
 * Returns { opened, current, sections, durationSeconds, startedAt, note }.
 */
export function summarizeReview(record, fingerprint) {
  if (!record) return { opened: false, current: false, sections: [], durationSeconds: 0, startedAt: null, note: '' };
  const sections = REVIEW_SECTIONS.filter((s) => record.sections?.[s]);
  const duration = record.startedAt && record.lastActivityAt
    ? Math.max(0, Math.round((Date.parse(record.lastActivityAt) - Date.parse(record.startedAt)) / 1000))
    : 0;
  return {
    opened: true,
    current: record.fingerprint === fingerprint,
    sections,
    durationSeconds: duration,
    startedAt: record.startedAt,
    note: record.note || '',
  };
}

/**
 * Observations for auditors about how an approval was reviewed. Never a
 * block, never a penalty: facts for a human to judge. Pure.
 * `reviews` = { [accountId]: summary }, `risk` = 'LOW' | ... | 'CRITICAL'.
 */
export function reviewObservations(reviews, risk, config = {}) {
  const quick = config.reviewQuickSeconds || {};
  const limit = Number(quick[risk] ?? 0);
  const out = [];
  for (const [accountId, r] of Object.entries(reviews || {})) {
    if (!r?.opened) {
      out.push({ accountId, kind: 'NOT_OPENED', text: 'Approved without opening the Review Room.' });
      continue;
    }
    if (!r.current) out.push({ accountId, kind: 'OLDER_VERSION', text: 'Reviewed an earlier version of the work than the one approved.' });
    if (limit > 0 && r.durationSeconds < limit) {
      out.push({ accountId, kind: 'QUICK', text: `Review took ${r.durationSeconds}s for a ${risk} risk change.` });
    }
  }
  return out;
}

/* ============================ storage (KVS) ============================ */

const key = (issueKey, accountId) => `review:${issueKey}:${accountId}`;

export async function getReviewRecord(issueKey, accountId) {
  return kvs.get(key(issueKey, accountId));
}

/**
 * Note that `accountId` opened `section` (or just the Review Room) for the
 * work with `fingerprint`. A new version of the work starts a fresh record.
 * Times are taken on the server, so they can't be adjusted from the browser.
 */
export async function recordReviewActivity(issueKey, accountId, fingerprint, section, now = new Date()) {
  const at = now.toISOString();
  const existing = await kvs.get(key(issueKey, accountId));
  const record = existing && existing.fingerprint === fingerprint
    ? existing
    : { fingerprint, startedAt: at, sections: {}, note: existing?.fingerprint === fingerprint ? existing.note : '' };
  if (section && REVIEW_SECTIONS.includes(section) && !record.sections[section]) record.sections[section] = at;
  record.lastActivityAt = at;
  await kvs.set(key(issueKey, accountId), record);
  return record;
}

/** Save the approver's optional note on the current review. */
export async function saveReviewNote(issueKey, accountId, fingerprint, note, now = new Date()) {
  const record = await recordReviewActivity(issueKey, accountId, fingerprint, null, now);
  record.note = String(note || '').trim().slice(0, MAX_NOTE);
  await kvs.set(key(issueKey, accountId), record);
  return record;
}
