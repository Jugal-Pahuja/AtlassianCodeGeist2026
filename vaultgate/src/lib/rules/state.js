/**
 * Per-ticket VaultGate status, kept SEPARATE from receipts.
 *
 * Receipts are frozen forever (changing one would break the chain), so
 * anything that changes over time — drift found later, expiry, shipping —
 * lives here instead:
 *
 *   state:<issueKey> = {
 *     state: 'CLEARED' | 'DRIFT' | 'EXPIRED' | 'SHIPPED' | 'TEMPORARY',
 *     receiptSeq, since, drift: [ ... ], history: [ ... ]
 *   }
 *
 * Every change is also mirrored to a Jira issue property so it is searchable
 * with JQL and visible to other tools.
 */
import { kvs } from '@forge/kvs';
import { setIssueState } from '../atlassian/jira.js';
import { publishStatus } from '../atlassian/twg.js';

export async function getState(issueKey) {
  return kvs.get(`state:${issueKey}`);
}

/** Overwrite the state (and mirror it to Jira). */
export async function setState(issueKey, next) {
  const value = { ...next, since: next.since || new Date().toISOString() };
  await kvs.set(`state:${issueKey}`, value);
  try {
    await setIssueState(issueKey, value.state, { receiptSeq: value.receiptSeq, driftCount: (value.drift || []).length });
  } catch (error) {
    // The KVS copy is the source of truth; the Jira mirror is best effort.
    console.warn(`VaultGate: could not mirror state for ${issueKey}: ${error.message}`);
  }
  // F15: also publish to Teamwork Graph (no-op until an admin connects it).
  await publishStatus(issueKey, value);
  return value;
}

/** Change only the `state` field, keeping drift records and adding history. */
export async function transitionState(issueKey, state, note) {
  const current = (await getState(issueKey)) || { drift: [], history: [] };
  const history = [...(current.history || []), { from: current.state || null, to: state, at: new Date().toISOString(), note }].slice(-50);
  return setState(issueKey, { ...current, state, since: new Date().toISOString(), history });
}

/**
 * Record a drift finding. Returns false if this exact finding was already
 * recorded (events can arrive twice), so callers don't comment twice.
 */
export async function addDrift(issueKey, finding) {
  const current = (await getState(issueKey)) || { drift: [], history: [] };
  const id = finding.type === 'page'
    ? `page:${finding.pageId}:v${finding.newVersion}`
    : `ticket:${finding.changelogId || finding.at}`;
  if ((current.drift || []).some((d) => d.id === id)) return false;
  const drift = [...(current.drift || []), { ...finding, id }].slice(-100);
  const history = [...(current.history || []), { from: current.state || null, to: 'DRIFT', at: new Date().toISOString(), note: finding.summary }].slice(-50);
  await setState(issueKey, { ...current, state: 'DRIFT', drift, history, since: current.state === 'DRIFT' ? current.since : new Date().toISOString() });
  return true;
}
