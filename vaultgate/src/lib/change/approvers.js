/**
 * F11 — Smart Approver Finder.
 *
 * Finds people who CAN approve (not involved anywhere in the chain, not a
 * contractor) and ranks them by:
 *   - knows the project   (issues they worked on there in the last 90 days)
 *   - available now       (fewer open issues assigned = more free)
 *   - not a buddy         (penalised if they often approve this owner's work)
 * Then writes a handover note. All deterministic: no LLM. The Rovo agent can
 * reword the note, but the choice of people is made here.
 */
import { getAssignableUsers, countIssues, jqlString } from '../atlassian/jira.js';
import { ringForPair } from '../reports/insights.js';

/** Pure ranking so it can be unit tested. */
export function rankCandidates(candidates) {
  return candidates
    .map((c) => ({
      ...c,
      score: Math.min(c.familiarity, 10) * 2 - Math.min(c.openWork, 15) - (c.ring ? 10 : 0) + (c.preferred ? 5 : 0),
    }))
    .sort((a, b) => b.score - a.score || a.displayName.localeCompare(b.displayName));
}

export async function findApprovers({ issueKey, evidence, config, rings = [], excludeIds = [], limit = 5, needed = [] }) {
  const involved = new Set(evidence.involvement.map((i) => i.accountId));
  const contractors = new Set(config.contractors || []);
  const users = (await getAssignableUsers(issueKey, 50))
    .filter((u) => u.accountType === 'atlassian' && u.active !== false)
    .filter((u) => !involved.has(u.accountId) && !contractors.has(u.accountId) && !excludeIds.includes(u.accountId))
    .slice(0, 10); // keep API calls bounded
  const ownerId = evidence.root.assigneeId || evidence.root.creatorId;
  const projectKey = evidence.root.projectKey;
  // People on the special lists (security / compliance / senior leads) get a boost when they are needed.
  const preferredIds = new Set(needed);

  const candidates = await Promise.all(users.map(async (u) => {
    const id = jqlString(u.accountId);
    let familiarity = 0;
    let openWork = 0;
    try {
      [familiarity, openWork] = await Promise.all([
        countIssues(`project = ${jqlString(projectKey)} AND (assignee = ${id} OR reporter = ${id}) AND updated >= -90d`),
        countIssues(`assignee = ${id} AND statusCategory != Done`),
      ]);
    } catch (error) {
      console.warn(`VaultGate: could not rank ${u.accountId}: ${error.message}`);
    }
    return {
      accountId: u.accountId,
      displayName: u.displayName,
      familiarity,
      openWork,
      ring: Boolean(ringForPair(rings, u.accountId, ownerId)),
      preferred: preferredIds.has(u.accountId),
    };
  }));

  return rankCandidates(candidates).slice(0, limit).map((c) => ({
    ...c,
    why: [
      'not involved in this work',
      c.familiarity ? `worked on ${c.familiarity} ${projectKey} issue(s) in 90 days` : `new to ${projectKey}`,
      `${c.openWork} open issue(s) assigned`,
      ...(c.preferred ? ['on a required sign-off list'] : []),
      ...(c.ring ? ['⚠ often approves this owner (buddy ring)'] : []),
    ].join(' · '),
  }));
}

/** Plain-text handover note for the chosen approver. */
export function handoverNote(evidence, risk, precheck) {
  const root = evidence.root;
  const docs = evidence.pages.filter((p) => p.ok).map((p) => `"${p.title}" v${p.version}`);
  return [
    `Release ${root.key}: ${root.summary}`,
    `Risk: ${risk.level} — ${risk.reasons.join('; ')}.`,
    `Needs ${risk.needed} independent sign-off(s).`,
    docs.length ? `Specs to read: ${docs.join(', ')}.` : 'No linked specs.',
    `Pre-check: ${precheck.summary}`,
    `Linked tickets checked: ${evidence.issues.length}.`,
  ].join('\n');
}
