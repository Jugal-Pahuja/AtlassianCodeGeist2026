/**
 * F16 — "What would we have caught?" replay scan.
 *
 * Looks back at releases finished in the last 90 days — BEFORE VaultGate was
 * protecting them — and asks the same questions VaultGate asks today:
 *   - was the person who moved it to Done involved in the work? (self-approval)
 *   - was a linked spec edited AFTER that approval?               (drift)
 *   - was it approved within seconds of reaching that status?     (rubber stamp)
 *
 * Nothing is changed: it only reads. Work is done in small steps (a few
 * tickets per call) so no single function call can time out:
 *   startReplay() -> queue of ticket keys
 *   replayStep()  -> processes the next few, saves results
 * The admin page calls replayStep in a loop; the hourly job also finishes
 * any unfinished scan (e.g. the one started automatically on install).
 */
import { kvs } from '@forge/kvs';
import { searchIssues, getChangelog } from '../atlassian/jira.js';
import { collectEvidence } from '../rules/evidence.js';
import { evaluate } from '../rules/sod.js';
import { secondsBetween } from '../rules/util.js';

const KEY = 'replay';
const PER_STEP = 4;

/** Pure: who moved the ticket to its final status, when, and when it got the status before. */
export function findApproval(changelog) {
  const statusChanges = changelog
    .filter((e) => (e.items || []).some((i) => i.fieldId === 'status' || i.field === 'status'))
    .sort((a, b) => (a.created < b.created ? -1 : 1));
  const last = statusChanges[statusChanges.length - 1];
  if (!last?.author?.accountId) return null;
  const before = statusChanges[statusChanges.length - 2];
  return { approverId: last.author.accountId, approvedAt: last.created, previousStatusAt: before?.created || null };
}

/** Pure: judge one past release from its evidence. */
export function judgeRelease(evidence, approval, config) {
  const decision = evaluate({ ...evidence, statusEnteredAt: null }, approval.approverId, config);
  const editedAfter = evidence.involvement.filter((i) => i.refType === 'page' && i.when && i.when > approval.approvedAt);
  const seconds = approval.previousStatusAt ? secondsBetween(approval.previousStatusAt, approval.approvedAt) : null;
  return {
    issueKey: evidence.root.key,
    summary: evidence.root.summary,
    approverId: approval.approverId,
    approvedAt: approval.approvedAt,
    selfApproved: !decision.allowed,
    why: decision.violations.slice(0, 2).map((v) => v.detail),
    docsEditedAfter: [...new Set(editedAfter.map((i) => i.ref))].length,
    rubberStamp: seconds !== null && seconds >= 0 && seconds < config.rubberStampSeconds,
    seconds,
  };
}

/** Pure: headline numbers. */
export function summarise(items) {
  const blocked = items.filter((i) => i.selfApproved || i.docsEditedAfter > 0);
  return {
    scanned: items.length,
    wouldHaveBlocked: blocked.length,
    selfApproved: items.filter((i) => i.selfApproved).length,
    docsEditedAfterApproval: items.filter((i) => i.docsEditedAfter > 0).length,
    rubberStamps: items.filter((i) => i.rubberStamp).length,
    headline: `If VaultGate had been on, ${blocked.length} of ${items.length} releases would have been blocked. `
      + `${items.filter((i) => i.selfApproved).length} were self-approved. `
      + `${items.filter((i) => i.docsEditedAfter > 0).length} had docs edited after approval.`,
  };
}

export async function startReplay(days = 90, projectKey = '') {
  const scope = projectKey ? `project = "${String(projectKey).replace(/"/g, '')}" AND ` : '';
  const found = await searchIssues(`${scope}statusCategory = Done AND updated >= -${days}d ORDER BY updated DESC`, ['summary'], 100);
  const state = { startedAt: new Date().toISOString(), days, projectKey, queue: found.map((i) => i.key), items: [], errors: 0, done: false };
  state.done = state.queue.length === 0;
  state.summary = summarise([]);
  await kvs.set(KEY, state);
  return publicState(state);
}

export async function replayStep(config) {
  const state = await kvs.get(KEY);
  if (!state || state.done) return state ? publicState(state) : null;
  const batch = state.queue.splice(0, PER_STEP);
  // Depth 1 keeps the scan fast; the live firewall uses the full configured depth.
  const scanConfig = { ...config, depth: Math.min(config.depth, 1) };
  const results = await Promise.all(batch.map(async (key) => {
    try {
      const approval = findApproval(await getChangelog(key));
      if (!approval) return null;
      const evidence = await collectEvidence(key, scanConfig);
      return judgeRelease(evidence, approval, config);
    } catch (error) {
      console.warn(`VaultGate replay: ${key}: ${error.message}`);
      state.errors += 1;
      return null;
    }
  }));
  state.items.push(...results.filter(Boolean));
  state.done = state.queue.length === 0;
  state.summary = summarise(state.items);
  await kvs.set(KEY, state);
  return publicState(state);
}

export async function getReplay() {
  const state = await kvs.get(KEY);
  return state ? publicState(state) : null;
}

function publicState(state) {
  return {
    startedAt: state.startedAt,
    days: state.days,
    remaining: state.queue.length,
    done: state.done,
    errors: state.errors,
    summary: state.summary,
    // Most interesting first: blocked ones.
    items: [...state.items].sort((a, b) => Number(b.selfApproved || b.docsEditedAfter > 0) - Number(a.selfApproved || a.docsEditedAfter > 0)).slice(0, 100),
  };
}
