/**
 * Admin-editable settings, stored in Forge Key-Value Storage under one key.
 *
 * Every setting has a safe default, so the app works the moment it is
 * installed — the admin page only needs to be visited to tune behaviour.
 */
import { kvs } from '@forge/kvs';
import { unique } from './util.js';
import { enforceHardLocks } from './locks.js';
import { normalizeTemplate } from '../change/autopilot.js';
import { normalizeIdentity } from '../change/code.js';

const CONFIG_KEY = 'config';

// F18 rule pack ids (definitions live in packs.js).
export const KNOWN_PACKS = ['ISO27001', 'PCI-DSS', 'DORA', 'SOX', 'RBI'];

export const DEFAULT_CONFIG = {
  // How many "steps back" to look for hidden involvement (1 = direct links
  // only, 2 = also the parent epic, linked tickets' parents and their docs).
  depth: 2,

  // An approval older than this many days (and not yet shipped) expires.
  expiryDays: 14,

  // Approvals given less than this many seconds after the ticket reached its
  // current status are flagged as a possible "rubber stamp".
  rubberStampSeconds: 60,

  // Buddy ring: two people approving each other at least this many times
  // within `buddyWindowDays` get flagged.
  buddyMinApprovals: 2,
  buddyWindowDays: 90,

  // If VaultGate cannot finish its check (e.g. an API is down), should the
  // approval be blocked (true = "fail closed", the safe banking default)?
  failClosed: true,

  // Jira changelog fields that are NOT treated as "editing the work".
  // Moving a ticket through statuses or ranking it on a board is not authoring.
  ignoredFields: ['status', 'resolution', 'Rank', 'Sprint', 'assignee', 'Workflow', 'WorklogId', 'timespent', 'timeestimate'],

  // Shows the "simulate tampering" buttons on the admin page (for demos).
  demoMode: false,

  // F4: when an approved release is changed (ticket or linked spec), move the
  // ticket back to the status it was in before approval so it must be
  // approved again. Off = only warn and mark it as drifted.
  reopenOnDrift: true,

  /* ---------------------------- Part B settings ---------------------------- */

  // F7 break-glass. Allowed any time by default; admins can restrict it to
  // outside business hours. A reason (20+ characters) OR a linked incident is required.
  breakGlassEnabled: true,
  breakGlassOutOfHoursOnly: false,
  businessHours: { start: 9, end: 18 },   // local hours, Mon-Fri
  utcOffsetMinutes: 330,                   // bank's timezone (330 = India)
  breakGlassReviewHours: 24,               // review ticket deadline
  reviewProjectKey: '',                    // '' = same project as the release

  // F12 risk: banking areas detected by keywords in the ticket / changed files.
  riskAreas: [
    { name: 'Payments', keywords: ['payment', 'upi', 'card', 'transfer', 'neft', 'imps'], weight: 2 },
    { name: 'Ledger', keywords: ['ledger', 'settlement', 'interest', 'loan', 'balance'], weight: 2 },
    { name: 'Customer data', keywords: ['kyc', 'pii', 'customer data', 'account number', 'aadhaar', 'pan'], weight: 1 },
  ],
  // Jira Service Management project holding incidents ('' = skip incident history).
  incidentProjectKey: '',
  incidentLookbackDays: 180,
  // Independent sign-offs needed per risk level.
  quorum: { LOW: 1, MEDIUM: 2, HIGH: 2, CRITICAL: 3 },
  // Critical releases need one sign-off from each of these lists (if filled in).
  securityApprovers: [],
  complianceApprovers: [],

  // F10 pre-check. When true, a failed REQUIRED check blocks approval.
  precheckBlocks: true,

  // F11 fast lane: ping the best approver automatically when the pre-check is green.
  fastLane: true,

  // F13 freeze calendar.
  freezeWindows: [],                       // [{ name, start: ISO, end: ISO }]
  freezeMonthDays: [],                     // [{ name: 'Salary day', days: [1, 30] }]

  // F14 contractor guard.
  contractors: [],                         // accountIds of vendors / contractors
  seniorLeads: [],                         // full-time leads who can co-sign contractor work

  // F8 bank rules told to AI coding assistants.
  protectedPaths: [
    { pattern: 'src/payments/crypto/', rule: 'Card-encryption code: needs 2 independent sign-offs and a security review.', minRisk: 'CRITICAL' },
  ],

  // F9 audit room: Confluence space key for the scorecard page.
  auditSpaceKey: '',

  /* --------------------------- Part C/D settings --------------------------- */

  // F16 watch-only mode: VaultGate checks and records what it WOULD block,
  // but never stops a transition. Lets a bank try it with zero risk.
  watchOnly: false,

  // F17 guard the guard: settings changes need a second Jira admin.
  requireSecondAdmin: true,

  // F18 rule packs switched on (RBI, PCI-DSS, DORA, SOX). Each pack only sets
  // other VaultGate settings; the list also drives F24 receipt rule tags.
  activePacks: [],
  // F18 rule change radar: Confluence page ids of the bank's rule/policy pages.
  rulePageIds: [],

  // F23 approver promise: HIGH/CRITICAL approvals need a signed checklist.
  requirePromise: true,

  // F26 AI agents: [{ agentId, ownerId, name }] — the human owner of each bot/agent account.
  agentOwners: [],

  // F21 access cleanup: flag people with no activity in a project for this many days.
  accessInactiveDays: 60,

  // F27 weekly leadership summary page in the Audit Room space.
  weeklySummary: true,

  /* ------------------------- Change Autopilot ------------------------- */

  // When on, every release is sorted into a lane (STANDARD / NORMAL /
  // EMERGENCY) and NORMAL changes need a CAB member among the approvers.
  changeAutopilot: false,
  // Change Advisory Board members (accountIds).
  cabMembers: [],
  // Admin-approved standard-change templates a ticket can claim with the
  // label `std-<id>`: [{ id, name, maxRisk: 'LOW' | 'MEDIUM', description }]
  standardChanges: [],

  /* --------------------------- Code evidence --------------------------- */

  // Releases at or above this risk need VERIFIED code evidence (signed
  // attestation) before anyone can approve. 'NEVER' = only when it arrives.
  // Anything touching a protected code path always needs it.
  codeEvidenceMinRisk: 'HIGH',
  // Map code-hosting identities to Atlassian accounts:
  // [{ accountId, name, ids: ['github:priya-dev', 'email:priya@bank.com'] }]
  codeIdentities: [],

  /* ----------------------------- Review Room ----------------------------- */

  // Off by default: approvers review as they see fit and VaultGate only
  // records what was reviewed. When on, the Review Room must have been
  // opened for the CURRENT version of the work before approving.
  requireReviewRoom: false,

  // NOT CHECKED: when part of the chain (a linked spec, ticket or the code
  // evidence) cannot be read, block the approval. On by default.
  blockOnUnreadable: true,
  // A review shorter than this (seconds) is noted as an observation for
  // auditors. Never a block. 0 = no observation for that risk level.
  reviewQuickSeconds: { LOW: 0, MEDIUM: 20, HIGH: 60, CRITICAL: 120 },
};

/** Read settings, filling any missing values from the defaults. */
export async function getConfig() {
  const saved = (await kvs.get(CONFIG_KEY)) || {};
  // Hard locks are applied on every read, whatever is stored.
  return enforceHardLocks({ ...DEFAULT_CONFIG, ...saved });
}

/** Save already-validated settings (used after F17 approval). */
export async function writeConfig(next) {
  await kvs.set(CONFIG_KEY, next);
  return next;
}

/** Validate and save in one step (no second-admin check — callers decide). */
export async function saveConfig(input) {
  return writeConfig(normalizeConfig(input, await getConfig()));
}

/**
 * Validate settings. Unknown keys are dropped and numbers are clamped to
 * sensible ranges so a typo can't disable the firewall. Pure.
 */
export function normalizeConfig(input, current) {
  const clampInt = (value, min, max, fallback) => {
    const n = Number.parseInt(value, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  const next = {
    depth: clampInt(input.depth, 1, 3, current.depth),
    expiryDays: clampInt(input.expiryDays, 1, 365, current.expiryDays),
    rubberStampSeconds: clampInt(input.rubberStampSeconds, 0, 86400, current.rubberStampSeconds),
    buddyMinApprovals: clampInt(input.buddyMinApprovals, 1, 100, current.buddyMinApprovals),
    buddyWindowDays: clampInt(input.buddyWindowDays, 1, 365, current.buddyWindowDays),
    // Hard lock: fail-closed can never be switched off (see locks.js).
    failClosed: true,
    demoMode: typeof input.demoMode === 'boolean' ? input.demoMode : current.demoMode,
    ignoredFields: Array.isArray(input.ignoredFields)
      ? input.ignoredFields.map((f) => String(f).trim()).filter(Boolean)
      : current.ignoredFields,
  };
  // Part B: booleans, people lists and JSON-ish lists.
  const bool = (key) => (typeof input[key] === 'boolean' ? input[key] : current[key]);
  const ids = (key) => (Array.isArray(input[key]) ? unique(input[key].map(String)) : current[key]);
  const list = (key, check) => (Array.isArray(input[key]) && input[key].every(check) ? input[key] : current[key]);
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  Object.assign(next, {
    breakGlassEnabled: bool('breakGlassEnabled'),
    breakGlassOutOfHoursOnly: bool('breakGlassOutOfHoursOnly'),
    precheckBlocks: bool('precheckBlocks'),
    fastLane: bool('fastLane'),
    reopenOnDrift: bool('reopenOnDrift'),
    businessHours: isObj(input.businessHours)
      ? { start: clampInt(input.businessHours.start, 0, 23, 9), end: clampInt(input.businessHours.end, 1, 24, 18) }
      : current.businessHours,
    utcOffsetMinutes: clampInt(input.utcOffsetMinutes, -720, 840, current.utcOffsetMinutes),
    breakGlassReviewHours: clampInt(input.breakGlassReviewHours, 1, 168, current.breakGlassReviewHours),
    reviewProjectKey: typeof input.reviewProjectKey === 'string' ? input.reviewProjectKey.trim().toUpperCase() : current.reviewProjectKey,
    incidentProjectKey: typeof input.incidentProjectKey === 'string' ? input.incidentProjectKey.trim().toUpperCase() : current.incidentProjectKey,
    incidentLookbackDays: clampInt(input.incidentLookbackDays, 1, 730, current.incidentLookbackDays),
    auditSpaceKey: typeof input.auditSpaceKey === 'string' ? input.auditSpaceKey.trim() : current.auditSpaceKey,
    quorum: isObj(input.quorum)
      ? Object.fromEntries(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((l) => [l, clampInt(input.quorum[l], 1, 5, current.quorum[l])]))
      : current.quorum,
    contractors: ids('contractors'),
    seniorLeads: ids('seniorLeads'),
    securityApprovers: ids('securityApprovers'),
    complianceApprovers: ids('complianceApprovers'),
    riskAreas: list('riskAreas', (a) => isObj(a) && a.name && Array.isArray(a.keywords)),
    freezeWindows: list('freezeWindows', (w) => isObj(w) && !Number.isNaN(Date.parse(w.start)) && !Number.isNaN(Date.parse(w.end))),
    freezeMonthDays: list('freezeMonthDays', (w) => isObj(w) && Array.isArray(w.days)),
    protectedPaths: list('protectedPaths', (p) => isObj(p) && typeof p.pattern === 'string'),
  });
  // Part C/D.
  Object.assign(next, {
    watchOnly: bool('watchOnly'),
    requireSecondAdmin: bool('requireSecondAdmin'),
    requirePromise: bool('requirePromise'),
    weeklySummary: bool('weeklySummary'),
    accessInactiveDays: clampInt(input.accessInactiveDays, 7, 365, current.accessInactiveDays),
    activePacks: Array.isArray(input.activePacks)
      ? unique(input.activePacks.map(String).filter((p) => KNOWN_PACKS.includes(p)))
      : current.activePacks,
    rulePageIds: Array.isArray(input.rulePageIds)
      ? unique(input.rulePageIds.map((x) => String(x).trim()).filter((x) => /^\d+$/.test(x)))
      : current.rulePageIds,
    agentOwners: list('agentOwners', (a) => isObj(a) && a.agentId && a.ownerId),
  });
  // Change Autopilot. Templates are validated one by one; if ANY template is
  // invalid the whole list is rejected, so a typo can't silently drop a rule.
  const templates = Array.isArray(input.standardChanges) ? input.standardChanges.map(normalizeTemplate) : null;
  const templateIds = templates ? templates.filter(Boolean).map((t) => t.id) : [];
  Object.assign(next, {
    changeAutopilot: bool('changeAutopilot'),
    cabMembers: ids('cabMembers'),
    standardChanges: templates && templates.every(Boolean) && new Set(templateIds).size === templateIds.length
      ? templates
      : current.standardChanges,
  });
  // Code evidence. Same all-or-nothing rule for the identity map.
  const identities = Array.isArray(input.codeIdentities) ? input.codeIdentities.map(normalizeIdentity) : null;
  Object.assign(next, {
    codeEvidenceMinRisk: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'NEVER'].includes(String(input.codeEvidenceMinRisk || '').toUpperCase())
      ? String(input.codeEvidenceMinRisk).toUpperCase()
      : current.codeEvidenceMinRisk,
    codeIdentities: identities && identities.every(Boolean) ? identities : current.codeIdentities,
  });
  // Review Room.
  Object.assign(next, {
    requireReviewRoom: bool('requireReviewRoom'),
    blockOnUnreadable: bool('blockOnUnreadable'),
    reviewQuickSeconds: isObj(input.reviewQuickSeconds)
      ? Object.fromEntries(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((l) => [l, clampInt(input.reviewQuickSeconds[l], 0, 3600, current.reviewQuickSeconds?.[l] ?? 0)]))
      : current.reviewQuickSeconds,
  });
  return enforceHardLocks(next);
}
