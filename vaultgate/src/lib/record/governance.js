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

/** Short human text for a change list. */
export function describeChanges(changes) {
  const show = (v) => {
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    return text && text.length > 60 ? `${text.slice(0, 57)}…` : text;
  };
  return changes.map((c) => `${c.key}: ${show(c.from)} → ${show(c.to)}`);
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
  };
  await kvs.set(PROPOSAL_KEY, proposal, { ttl: { unit: 'DAYS', value: 7 } });
  return { applied: false, proposal: { id: proposal.id, proposedBy: accountId, at: proposal.at, label: proposal.label, text: proposal.text } };
}

export async function getProposal() {
  const p = await kvs.get(PROPOSAL_KEY);
  return p ? { id: p.id, proposedBy: p.proposedBy, at: p.at, label: p.label, text: p.text } : null;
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
