/**
 * The release gate — combines Part A (SoD) with Part B rules into ONE decision.
 *
 *   assess()  gathers everything about a release (evidence, risk, pre-check,
 *             freeze, sign-offs so far). Makes API calls.
 *   decide()  pure: given that assessment and an approver, may they approve?
 *
 * Used by the workflow validator, the issue panel and the MCP / Rovo tools,
 * so every surface gives exactly the same answer.
 *
 * Order of checks:
 *   1. Break-glass token for this person   -> allowed (TEMPORARY, F7)
 *   2. Freeze window                        -> blocked, queued (F13)
 *   3. SoD involvement + contractor guard   -> blocked (F1, F14)
 *   3a. Part of the chain could not be read (NOT CHECKED) -> blocked (setting)
 *   3b. Code review not independent, or required code evidence missing -> blocked
 *   4. Pre-check required items             -> blocked (F10)
 *   5. Sign-off quorum for the risk level   -> sign-off recorded, wait for more (F12)
 *   6. Change Autopilot: a NORMAL change    -> sign-off recorded, needs a CAB member
 *
 * Before any of these: AI agents / bots are refused outright (hard lock,
 * see locks.js). No setting can change that order.
 */
import { kvs } from '@forge/kvs';
import { collectEvidence } from './evidence.js';
import { evaluate, sodMessage } from './sod.js';
import {
  scoreRisk, runPrecheck, activeFreeze, contractorsInvolved, quorumStatus, matchRiskAreas, matchProtectedPaths, changedFiles,
} from './policy.js';
import { countIssues, jqlString } from '../atlassian/jira.js';
import { classifyLane, cabRequirement } from '../change/autopilot.js';
import { codeRequired, codeGate, getIntakeSecret } from '../change/code.js';

/** F12: past incidents per touched area, from the JSM incident project. */
export async function countIncidents(evidence, config) {
  if (!config.incidentProjectKey) return {};
  const result = {};
  for (const area of matchRiskAreas(evidence, config)) {
    const words = area.keywords.slice(0, 6).map((k) => `text ~ ${jqlString(k)}`).join(' OR ');
    const jql = `project = ${jqlString(config.incidentProjectKey)} AND created >= -${config.incidentLookbackDays}d AND (${words})`;
    try {
      result[area.name] = await countIssues(jql);
    } catch (error) {
      console.warn(`VaultGate: incident count for ${area.name} failed: ${error.message}`);
    }
  }
  return result;
}

/** Sign-offs collected so far. They reset if the ticket content changed. */
export async function getSignoffs(issueKey, contentHash) {
  const saved = await kvs.get(`signoffs:${issueKey}`);
  if (!saved || saved.contentHash !== contentHash) return [];
  return saved.list || [];
}

export async function recordSignoff(issueKey, contentHash, accountId, now = new Date()) {
  const list = await getSignoffs(issueKey, contentHash);
  if (!list.some((s) => s.accountId === accountId)) list.push({ accountId, at: now.toISOString() });
  await kvs.set(`signoffs:${issueKey}`, { contentHash, list });
  return list;
}

export async function clearSignoffs(issueKey) {
  await kvs.delete(`signoffs:${issueKey}`);
}

/** Valid break-glass token for this ticket, if any. */
export async function getBreakGlass(issueKey, now = new Date()) {
  const token = await kvs.get(`breakglass:${issueKey}`);
  if (!token || new Date(token.expiresAt) < now) return null;
  return token;
}

/** Gather everything needed to decide. */
export async function assess(issueKey, config, now = new Date()) {
  const evidence = await collectEvidence(issueKey, config);
  const contractors = contractorsInvolved(evidence, config);
  const incidents = await countIncidents(evidence, config);
  const risk = scoreRisk(evidence, config, incidents, contractors.length > 0);
  const precheck = runPrecheck(evidence, risk);
  const freeze = activeFreeze(config, now);
  const signoffs = await getSignoffs(issueKey, evidence.root.contentHash);
  const breakGlass = await getBreakGlass(issueKey, now);
  // F14: contractor touched a sensitive area -> a senior lead must co-sign.
  const needsSeniorLead = contractors.length > 0 && risk.areas.length > 0;
  // F23: signed approver promises for THIS version of the ticket.
  const savedPromises = await kvs.get(`promises:${issueKey}`);
  const promises = savedPromises?.contentHash === evidence.root.contentHash ? savedPromises.by || {} : {};
  // Code evidence: is verified code evidence required for this release?
  // Until the bank has set up code evidence (generated the signing secret),
  // a missing attestation is a visible WARNING, not a block: nobody can send
  // evidence before setup, and a fresh install should not stop releases for
  // something it never asked for. Once set up, the rule is enforced.
  const policyNeedsCode = codeRequired(risk, matchProtectedPaths(changedFiles(evidence), config), config);
  const codeSetUp = policyNeedsCode ? Boolean(await getIntakeSecret()) : true;
  const needsCode = policyNeedsCode && codeSetUp;
  if (policyNeedsCode && !codeSetUp && !evidence.code?.available) {
    evidence.warnings = [...(evidence.warnings || []), 'This release would need signed code evidence, but code evidence is not set up yet (no signing secret). It is not enforced until an admin sets it up in VaultGate settings.'];
  }
  const base = { evidence, contractors, incidents, risk, precheck, freeze, signoffs, breakGlass, needsSeniorLead, promises, needsCode };
  // Change Autopilot lane (pure; computed even when the Autopilot is off so
  // the panel can preview it).
  return { ...base, lane: classifyLane(base, config) };
}

/**
 * Pure decision. Returns:
 *   { allowed, kind: 'NORMAL'|'BREAK_GLASS', reason, sod, quorum, recordSignoff, message }
 * `reason` is one of: OK, BREAK_GLASS, FREEZE, SOD, PRECHECK, QUORUM.
 */
export function decide(a, approverId, config, now = new Date(), { approverIsAgent = false } = {}) {
  // F26: an AI agent / bot can NEVER approve — not even with break-glass.
  const registeredAgent = (config.agentOwners || []).some((x) => x.agentId === approverId);
  if (approverIsAgent || registeredAgent) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'AGENT', sod: { violations: [], warnings: [] },
      message: 'VaultGate: AI agents and bots can never approve releases. A human independent approver must do it.',
    };
  }

  if (a.breakGlass && a.breakGlass.accountId === approverId) {
    return {
      allowed: true, kind: 'BREAK_GLASS', reason: 'BREAK_GLASS', sod: { violations: [], warnings: [] },
      message: 'Emergency override in use. This release will be marked TEMPORARY until reviewed.',
    };
  }

  if (a.freeze) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'FREEZE',
      message: `VaultGate: releases are frozen (${a.freeze.name}${a.freeze.until ? ` until ${a.freeze.until}` : ' today'}). Your request is queued and you'll be notified when the freeze ends. For a real emergency use Break-glass in the VaultGate panel.`,
    };
  }

  const sod = evaluate(a.evidence, approverId, config, now);
  if ((config.contractors || []).includes(approverId)) {
    sod.violations.unshift({ rule: 'CG-1', title: 'Contractors cannot approve', detail: 'You are registered as a contractor/vendor, and contractors can never approve releases.', hop: 0, hopName: 'policy' });
    sod.allowed = false;
  }
  if (sod.violations.length) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'SOD', sod,
      // Short, scannable text: Jira's error flag collapses line breaks.
      message: sodMessage(sod.violations),
    };
  }

  // NOT CHECKED: if part of the chain could not be read, VaultGate cannot
  // prove the approver is independent of it. On by default (zero tolerance);
  // a bank can switch it to "warn only" (two-admin rule).
  const unreadable = a.evidence.unchecked || [];
  if (unreadable.length && config.blockOnUnreadable !== false) {
    const what = { page: 'Confluence page', issue: 'ticket', code: 'code evidence on' };
    const lines = unreadable.slice(0, 3).map((u) => `${what[u.kind] || u.kind} ${u.ref}: ${u.reason}`).join('; ');
    return {
      allowed: false, kind: 'NORMAL', reason: 'UNCHECKED', sod,
      message: `VaultGate could not read part of this release, so it cannot prove you are independent of it. Not checked: ${lines}. Next: give VaultGate access or remove the link, then try again.`,
    };
  }

  // Code evidence: findings always block; missing/unmapped evidence blocks
  // when this release requires code evidence.
  const code = codeGate(a.evidence.code, a.needsCode);
  if (code) {
    return { allowed: false, kind: 'NORMAL', reason: code.reason, sod, message: code.message };
  }

  if (config.precheckBlocks && a.precheck.failedRequired.length) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'PRECHECK', sod,
      // One line per idea, no bullets (Jira's error flag collapses line breaks).
      message: `VaultGate pre-check failed. Missing: ${a.precheck.failedRequired.map((c) => c.title).join(', ')}. Next: ${a.precheck.failedRequired.map((c) => c.fix.replace(/\.$/, '')).join('; ')}, then try again.`,
    };
  }

  // F23: high-risk approvals need the approver's signed promise first.
  if (needsPromise(a, config) && !a.promises?.[approverId]) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'PROMISE', sod,
      message: `VaultGate: this release is risk ${a.risk.level}. Before approving, sign the Approver Promise in the VaultGate panel on this ticket ("I reviewed the change itself", "I checked the rollback plan", "I have no conflict of interest").`,
    };
  }

  const withMe = [...a.signoffs.filter((s) => s.accountId !== approverId), { accountId: approverId, at: now.toISOString() }];
  const quorum = quorumStatus(withMe, a.risk, config, a.needsSeniorLead);
  if (!quorum.complete) {
    return {
      allowed: false, kind: 'NORMAL', reason: 'QUORUM', sod, quorum, recordSignoff: true,
      message: `✔ VaultGate recorded your independent sign-off (${quorum.people.length} so far). This release is risk ${a.risk.level}, so it still needs: ${quorum.missing.join('; ')}. The last required approver's transition will go through.`,
    };
  }

  // Change Autopilot: a NORMAL change also needs a CAB member among the signers.
  const cab = cabRequirement(a.lane, quorum.people, config);
  if (cab) {
    return { allowed: false, kind: 'NORMAL', reason: cab.reason, sod, quorum, recordSignoff: true, message: cab.message };
  }

  return { allowed: true, kind: 'NORMAL', reason: 'OK', sod, quorum, message: 'Approved.' };
}

/** F23: does this release need an Approver Promise? */
export function needsPromise(a, config) {
  return Boolean(config.requirePromise) && ['HIGH', 'CRITICAL'].includes(a.risk?.level);
}

export const PROMISE_ITEMS = [
  { id: 'reviewed', text: 'I reviewed the change itself (code, spec or settings), not only the ticket.' },
  { id: 'rollback', text: 'I checked the rollback plan and it would undo this change.' },
  { id: 'independent', text: 'I did not work on this change and have no conflict of interest with those who did.' },
];

/** F23: save a signed promise (all items must be ticked). */
export async function signPromise(issueKey, contentHash, accountId, answers, now = new Date()) {
  const missing = PROMISE_ITEMS.filter((item) => answers?.[item.id] !== true);
  if (missing.length) throw new Error(`Tick every statement to sign the promise (missing: ${missing.map((m) => m.id).join(', ')}).`);
  const saved = await kvs.get(`promises:${issueKey}`);
  const by = saved?.contentHash === contentHash ? saved.by || {} : {};
  by[accountId] = { answers: PROMISE_ITEMS.map((i) => i.text), at: now.toISOString() };
  await kvs.set(`promises:${issueKey}`, { contentHash, by });
  return by[accountId];
}

/** F27: remember real blocks (not sign-off recordings) for the leadership board. */
export async function logBlock(entry) {
  const log = (await kvs.get('block-log')) || [];
  log.push(entry);
  await kvs.set('block-log', log.slice(-1000));
}

/** F13: remember who was stopped by a freeze so they're told when it lifts. */
export async function enqueueFrozen(issueKey, accountId, freeze, now = new Date()) {
  const queue = (await kvs.get('freeze-queue')) || {};
  const entry = queue[issueKey] || { people: [], since: now.toISOString(), freeze: freeze.name };
  if (!entry.people.includes(accountId)) entry.people.push(accountId);
  queue[issueKey] = entry;
  await kvs.set('freeze-queue', queue);
}
