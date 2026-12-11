/**
 * F17 — Guard the guard.
 *
 * Without this, a sneaky admin could turn VaultGate off, approve their own
 * release, and turn it back on. So every change to VaultGate's own settings
 * (rules, freeze calendar, people lists, rule packs) is:
 *   1. PROPOSED by one Jira admin (nothing changes yet),
 *   2. APPROVED by a DIFFERENT Jira admin (only then applied),
 *   3. written into the tamper-proof receipt chain as a CONFIG_CHANGE receipt.
 *
 * Even switching this rule off is itself a change that needs two admins.
 * If `requireSecondAdmin` is already off, changes apply at once but are
 * still recorded in the chain.
 */
import { kvs } from '@forge/kvs';
import { getConfig, normalizeConfig, writeConfig } from '../rules/config.js';
import { appendReceipt } from './receipts.js';
import { stableStringify } from '../rules/util.js';

const PROPOSAL_KEY = 'config-proposal';
export const SETTINGS_KEY = 'VAULTGATE-SETTINGS'; // pseudo issue key for settings receipts

/** Which settings differ (pure). */
export function diffConfig(current, next) {
  return Object.keys(next)
    .filter((key) => stableStringify(current[key]) !== stableStringify(next[key]))
    .map((key) => ({ key, from: current[key], to: next[key] }));
}

/* ------------------- readable descriptions of changes ------------------- */

// The names admins see on the Settings page.
const LABELS = {
  depth: 'How far back to check (steps)', expiryDays: 'Approval expires after (days)',
  rubberStampSeconds: 'Rubber stamp: faster than (seconds)', buddyMinApprovals: 'Buddy ring: approvals each way',
  buddyWindowDays: 'Buddy ring: look back (days)', ignoredFields: 'Fields that are not "editing the work"',
  demoMode: 'Demo mode', reopenOnDrift: 'Send changed releases back for re-approval',
  breakGlassEnabled: 'Allow emergency overrides', breakGlassOutOfHoursOnly: 'Emergency overrides only outside business hours',
  businessHours: 'Business hours', utcOffsetMinutes: 'Bank timezone (minutes from UTC)',
  breakGlassReviewHours: 'Emergency review deadline (hours)', reviewProjectKey: 'Project for emergency review tickets',
  riskAreas: 'Banking risk areas', incidentProjectKey: 'Incident project', incidentLookbackDays: 'Incident history (days)',
  quorum: 'Sign-offs needed per risk level', securityApprovers: 'Security approvers', complianceApprovers: 'Compliance approvers',
  precheckBlocks: 'Readiness checks block approval', fastLane: 'Fast lane', freezeWindows: 'Freeze windows',
  freezeMonthDays: 'Monthly freeze days', contractors: 'Contractors', seniorLeads: 'Senior leads',
  protectedPaths: 'Protected code paths', auditSpaceKey: 'Audit Room Confluence space', watchOnly: 'Watch-only mode',
  requireSecondAdmin: 'Settings changes need a second admin', activePacks: 'Rule packs', rulePageIds: 'Watched rule pages',
  requirePromise: 'Approver promise for high risk', agentOwners: 'AI agents and their owners',
  accessInactiveDays: 'Access cleanup: no work for (days)', weeklySummary: 'Weekly summary page',
  changeAutopilot: 'Change Autopilot', cabMembers: 'CAB members', standardChanges: 'Standard-change templates',
  codeEvidenceMinRisk: 'Code evidence needed from risk', codeIdentities: 'Code identities',
  requireReviewRoom: 'Review room required before approving', blockOnUnreadable: "Block approval when part of the release can't be read",
  reviewQuickSeconds: 'Quick-review observation (seconds per risk)',
};
// Settings that are lists of people (Jira account ids): shown as avatars.
const PEOPLE = new Set(['securityApprovers', 'complianceApprovers', 'contractors', 'seniorLeads', 'cabMembers']);

const humanize = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const utc = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '?');
  return `${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })} ${d.toISOString().slice(11, 16)} UTC`;
};
const short = (text) => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

/** One list item in words. */
function itemText(key, item) {
  if (item === null || typeof item !== 'object') return String(item);
  if (key === 'freezeWindows') return `${item.name || 'Freeze'}: ${utc(item.start)} to ${utc(item.end)}`;
  if (key === 'freezeMonthDays') return `${item.name || 'Monthly freeze'}: day ${(item.days || []).join(', ')} of every month`;
  if (key === 'standardChanges') return `${item.name || item.id} (label std-${item.id}, up to ${item.maxRisk || 'LOW'} risk)`;
  if (key === 'riskAreas') return `${item.name}: ${(item.keywords || []).slice(0, 5).join(', ')}`;
  if (key === 'protectedPaths') return `${item.pattern}${item.minRisk ? ` (at least ${item.minRisk})` : ''}`;
  if (key === 'codeIdentities') return `${item.name || item.accountId}: ${(item.ids || []).join(', ')}`;
  return short(JSON.stringify(item));
}

/** A single value in words. */
function valueText(v) {
  if (v === true) return 'On';
  if (v === false) return 'Off';
  if (v === '' || v === null || v === undefined) return '(empty)';
  if (typeof v === 'object') return short(Object.entries(v).map(([k, x]) => `${k} ${x}`).join(', '));
  return String(v);
}

/**
 * Structured, readable change list for the admin page (pure):
 *   { label, kind: 'switch' | 'value' | 'list' | 'people', from, to, added, removed }
 */
export function explainChanges(changes) {
  return changes.map(({ key, from, to }) => {
    const label = LABELS[key] || humanize(key);
    if (typeof from === 'boolean' || typeof to === 'boolean') {
      return { key, label, kind: 'switch', from: valueText(from), to: valueText(to) };
    }
    if (Array.isArray(from) || Array.isArray(to)) {
      const a = from || [];
      const b = to || [];
      const sa = new Set(a.map((x) => stableStringify(x)));
      const sb = new Set(b.map((x) => stableStringify(x)));
      const added = b.filter((x) => !sa.has(stableStringify(x)));
      const removed = a.filter((x) => !sb.has(stableStringify(x)));
      if (PEOPLE.has(key)) return { key, label, kind: 'people', added, removed };
      return { key, label, kind: 'list', added: added.map((x) => itemText(key, x)), removed: removed.map((x) => itemText(key, x)) };
    }
    return { key, label, kind: 'value', from: valueText(from), to: valueText(to) };
  });
}

/** Plain one-line text per change (receipts, older screens). */
export function describeChanges(changes) {
  return explainChanges(changes).map((c) => {
    if (c.kind === 'switch' || c.kind === 'value') return `${c.label}: ${c.from} → ${c.to}`;
    const parts = [
      ...(c.added.length ? [`added ${c.kind === 'people' ? `${c.added.length} ${c.added.length === 1 ? 'person' : 'people'}` : c.added.join('; ')}`] : []),
      ...(c.removed.length ? [`removed ${c.kind === 'people' ? `${c.removed.length} ${c.removed.length === 1 ? 'person' : 'people'}` : c.removed.join('; ')}`] : []),
    ];
    return `${c.label}: ${parts.join(', ') || 'reordered'}`;
  });
}

async function record(changes, proposedBy, approvedBy, label) {
  return appendReceipt({
    version: 2,
    kind: 'CONFIG_CHANGE',
    issueKey: SETTINGS_KEY,
    summary: label || 'VaultGate settings change',
    approverId: approvedBy,
    ownerId: proposedBy,
    approvedAt: new Date().toISOString(),
    signoffs: [approvedBy],
    changes,
    evidence: { involved: [proposedBy], pages: [], issues: [] },
    warnings: [],
  }, { trackApproval: false });
}

/**
 * Propose new settings. Returns { applied: true, receipt } when no second
 * admin is required, else { applied: false, proposal }.
 */
export async function proposeChange(input, accountId, label) {
  const current = await getConfig();
  const next = normalizeConfig(input, current);
  const changes = diffConfig(current, next);
  if (!changes.length) return { applied: false, nothingChanged: true };

  if (!current.requireSecondAdmin) {
    await writeConfig(next);
    const receipt = await record(changes, accountId, accountId, label);
    return { applied: true, receiptSeq: receipt.seq, changes: describeChanges(changes) };
  }

  const existing = await kvs.get(PROPOSAL_KEY);
  if (existing && existing.proposedBy !== accountId) {
    throw new Error('Another admin already proposed a settings change. Approve or reject it first.');
  }
  const proposal = {
    id: `p-${Date.now()}`,
    proposedBy: accountId,
    at: new Date().toISOString(),
    label: label || 'Settings change',
    next,
    changes,
    text: describeChanges(changes),
    items: explainChanges(changes),
  };
  await kvs.set(PROPOSAL_KEY, proposal, { ttl: { unit: 'DAYS', value: 7 } });
  return { applied: false, proposal: { id: proposal.id, proposedBy: accountId, at: proposal.at, label: proposal.label, text: proposal.text, items: proposal.items } };
}

export async function getProposal() {
  const p = await kvs.get(PROPOSAL_KEY);
  // Proposals saved before readable items existed are explained on the fly.
  return p ? { id: p.id, proposedBy: p.proposedBy, at: p.at, label: p.label, text: p.text, items: p.items || explainChanges(p.changes || []) } : null;
}

/** A DIFFERENT admin approves: apply + record in the chain. */
export async function approveChange(id, accountId) {
  const p = await kvs.get(PROPOSAL_KEY);
  if (!p || p.id !== id) throw new Error('That settings change is no longer pending.');
  if (p.proposedBy === accountId) throw new Error('You proposed this change. A different Jira admin must approve it.');
  // Re-validate against the settings as they are NOW.
  const current = await getConfig();
  const next = normalizeConfig(p.next, current);
  await writeConfig(next);
  await kvs.delete(PROPOSAL_KEY);
  const receipt = await record(diffConfig(current, next), p.proposedBy, accountId, p.label);
  return { applied: true, receiptSeq: receipt.seq };
}

/** Any admin can reject; the proposer can withdraw. */
export async function rejectChange(id) {
  const p = await kvs.get(PROPOSAL_KEY);
  if (!p || p.id !== id) throw new Error('That settings change is no longer pending.');
  await kvs.delete(PROPOSAL_KEY);
  return { rejected: true };
}
