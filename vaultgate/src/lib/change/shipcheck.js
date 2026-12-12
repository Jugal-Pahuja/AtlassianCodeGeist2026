/**
 * F19 — "Approved = Shipped" check.
 *
 * Every version of code has a unique id (a commit id). VaultGate remembers
 * which commit was APPROVED (it is frozen into the receipt), and the deploy
 * pipeline reports which commit actually WENT LIVE. If they differ, something
 * slipped in between approval and release, and the release is flagged.
 *
 * Where the approved commit comes from (first match wins):
 *   1. the CI pipeline / AI tool calling the MCP tool `register-commit`,
 *   2. a line "Commit: <sha>" in the ticket description.
 * Where the deployed commit comes from: the MCP tool `report-deployment`,
 * which a deploy pipeline calls right after it ships.
 */
import { kvs } from '@forge/kvs';
import { getReceiptsForIssue, deactivate, isReleaseReceipt } from '../record/receipts.js';
import { transitionState, getState } from '../rules/state.js';
import { addAppComment, adf } from '../atlassian/jira.js';

const SHA_RE = /^[0-9a-f]{7,40}$/i;

/** Pure: same commit? Accepts short and full ids (git short ids are prefixes). */
export function sameCommit(a, b) {
  if (!a || !b) return false;
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/** Pure: commit id written in the ticket text as "Commit: abc1234". */
export function commitFromText(text) {
  const m = /commit(?:\s*id)?\s*[:=]\s*([0-9a-f]{7,40})\b/i.exec(text || '');
  return m ? m[1].toLowerCase() : null;
}

export function cleanSha(value) {
  const sha = String(value || '').trim().toLowerCase();
  if (!SHA_RE.test(sha)) throw new Error('A commit id must be 7–40 hexadecimal characters, e.g. 3f9c2ab.');
  return sha;
}

export async function registerCommit(issueKey, commitId, by) {
  const sha = cleanSha(commitId);
  const list = (await kvs.get(`commits:${issueKey}`)) || [];
  list.push({ sha, by, at: new Date().toISOString() });
  await kvs.set(`commits:${issueKey}`, list.slice(-20));
  return sha;
}

/** The commit that is being approved right now (latest registered, else from the text). */
export async function currentCommit(issueKey, text) {
  const list = (await kvs.get(`commits:${issueKey}`)) || [];
  return list.length ? list[list.length - 1].sha : commitFromText(text);
}

/**
 * Group repeated reports of the same deploy (older logs may hold duplicates).
 * Keeps the newest time, the first time and how many times it was reported. Pure.
 */
export function groupDeploys(entries) {
  const out = [];
  for (const d of entries || []) {
    const i = out.findIndex((e) => e.issueKey === d.issueKey && e.sha === d.sha && e.environment === d.environment && e.verdict === d.verdict && (e.receiptSeq || null) === (d.receiptSeq || null));
    if (i < 0) { out.push({ ...d, firstAt: d.firstAt || d.at, reports: d.reports || 1 }); continue; }
    const prev = out[i];
    out.splice(i, 1);
    out.push({ ...d, firstAt: prev.firstAt, reports: prev.reports + (d.reports || 1) });
  }
  return out;
}

/**
 * The pipeline reports what went live. Returns { verdict, ... } where verdict is
 *   MATCH       deployed exactly what was approved -> SHIPPED (verified)
 *   MISMATCH    deployed something else            -> flagged
 *   NO_APPROVAL nothing was ever approved          -> flagged
 *   UNVERIFIED  approved without a commit id       -> recorded, cannot prove
 */
export async function reportDeployment({ issueKey, commitId, environment, by }) {
  const sha = cleanSha(commitId);
  const receipts = (await getReceiptsForIssue(issueKey)).filter(isReleaseReceipt);
  const latest = receipts[receipts.length - 1];
  const state = await getState(issueKey);
  let verdict;
  if (!latest) verdict = 'NO_APPROVAL';
  else if (!latest.approvedCommit) verdict = 'UNVERIFIED';
  else verdict = sameCommit(latest.approvedCommit, sha) ? 'MATCH' : 'MISMATCH';

  const now = new Date().toISOString();
  const entry = { issueKey, sha, environment: environment || 'production', by, at: now, firstAt: now, reports: 1, verdict, receiptSeq: latest?.seq || null, approvedCommit: latest?.approvedCommit || null };
  const log = (await kvs.get('deploy-log')) || [];
  // The same deploy reported again (same ticket, commit, environment, verdict
  // and approval) updates its row instead of adding a duplicate. A different
  // commit, environment or approval is a new row, so no history is lost.
  const same = log.findIndex((e) => e.issueKey === issueKey && e.sha === sha && e.environment === entry.environment && e.verdict === verdict && (e.receiptSeq || null) === entry.receiptSeq);
  const repeat = same >= 0;
  if (repeat) {
    const prev = log[same];
    Object.assign(entry, { firstAt: prev.firstAt || prev.at, reports: (prev.reports || 1) + 1 });
    log.splice(same, 1);
  }
  log.push(entry);
  await kvs.set('deploy-log', log.slice(-500));
  if (repeat) return { ...entry, repeat: true, previousState: state?.state || null };

  if (verdict === 'MATCH') {
    await deactivate(issueKey);
    await transitionState(issueKey, 'SHIPPED', `Deployed ${sha.slice(0, 10)} to ${entry.environment}: matches approved commit (receipt #${latest.seq})`);
    await addAppComment(issueKey, [adf.paragraph(adf.text('✅ '), adf.bold('VaultGate: shipped = approved.'), adf.text(` ${entry.environment} is running commit `), adf.code(sha.slice(0, 10)), adf.text(`, exactly what receipt #${latest.seq} approved.`))]);
  } else if (verdict === 'MISMATCH' || verdict === 'NO_APPROVAL') {
    await transitionState(issueKey, 'MISMATCH', verdict === 'MISMATCH'
      ? `Deployed ${sha.slice(0, 10)} but approved ${latest.approvedCommit.slice(0, 10)}`
      : `Deployed ${sha.slice(0, 10)} without any approval`);
    await addAppComment(issueKey, [adf.paragraph(
      adf.text('🚩 '), adf.bold('VaultGate: what shipped is NOT what was approved.'),
      adf.text(verdict === 'MISMATCH'
        ? ` ${entry.environment} got commit ${sha.slice(0, 10)}, but receipt #${latest.seq} approved ${latest.approvedCommit.slice(0, 10)}. Something was added after approval — investigate now.`
        : ` Commit ${sha.slice(0, 10)} was deployed to ${entry.environment}, but this release was never approved.`),
    )]);
  } else {
    await addAppComment(issueKey, [adf.paragraph(adf.text('ℹ️ '), adf.bold('VaultGate:'), adf.text(` commit ${sha.slice(0, 10)} deployed, but no commit id was recorded at approval, so VaultGate cannot prove it is the approved code. Register the commit before approving next time.`))]);
  }
  return { ...entry, previousState: state?.state || null };
}
