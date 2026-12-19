/**
 * Admin Home: the first screen an admin sees.
 *
 *   - four headline numbers (approvals, independence, blocks, bypasses)
 *   - a SETUP CHECKLIST that VaultGate works out by itself, so a new admin
 *     immediately knows what is configured and what is missing
 *   - recent activity (approvals, blocks, bypasses) with the real reason
 *   - alerts that need a human (broken chain, overdue emergency reviews...)
 *
 * `buildHome` is PURE; the small storage helpers at the end record when the
 * approval check last ran, which is how VaultGate knows it is wired into a
 * workflow (it cannot read workflow configuration with its permissions).
 */
import { kvs } from '@forge/kvs';
import { isReleaseReceipt } from '../record/receipts.js';

// Plain words for the reasons recorded in the block log.
export const BLOCK_REASON_TEXT = {
  SOD: 'the approver worked on this release',
  CODE: 'code evidence problem',
  PRECHECK: 'readiness checks missing',
  FREEZE: 'release freeze in force',
  PROMISE: 'approver promise not signed',
  AGENT: 'an AI agent or bot tried to approve',
  BYPASS: 'approved without the VaultGate check',
  REVIEW: 'Review room not opened (bank policy)',
};

const DAY = 24 * 3600 * 1000;

/**
 * Everything the Home screen shows. Pure.
 * `input` = { receipts, blocks, breakGlass, verification, config, checkRuns,
 *             hasSecret, twgConnected, proposal, now }
 */
export function buildHome(input) {
  const {
    receipts = [], blocks = [], breakGlass = [], verification = { ok: true }, config = {},
    checkRuns = null, hasSecret = false, twgConnected = false, proposal = null, now = new Date(), anchor = null,
  } = input;
  const releases = receipts.filter(isReleaseReceipt);
  const normal = releases.filter((r) => r.kind !== 'BREAK_GLASS');
  const independent = normal.filter((r) => !(r.evidence?.involved || []).some((id) => (r.signoffs || [r.approverId]).includes(id)));
  const since = now.getTime() - 30 * DAY;
  const blocked30 = blocks.filter((b) => Date.parse(b.at) >= since && b.reason !== 'BYPASS');
  const bypasses = receipts.filter((r) => r.kind === 'BYPASS');

  const tiles = [
    { id: 'approvals', value: String(releases.length), label: 'approvals recorded' },
    { id: 'independent', value: normal.length ? `${Math.round((independent.length / normal.length) * 100)}%` : '—', label: 'checked by an independent person' },
    { id: 'blocked', value: String(blocked30.length), label: 'approvals stopped in the last 30 days' },
    { id: 'bypasses', value: String(bypasses.length), label: 'approvals that skipped VaultGate', bad: bypasses.length > 0 },
  ];

  // Setup checklist: status 'done' | 'todo' | 'optional', plus where to fix it.
  const setup = [
    checkRuns?.count
      ? { id: 'validator', status: 'done', title: 'Approval check is active', detail: `Last check: ${checkRuns.last.issueKey}, ${new Date(checkRuns.last.at).toLocaleString()}. Projects seen: ${Object.keys(checkRuns.projects || {}).join(', ')}.` }
      : { id: 'validator', status: 'todo', title: 'Add the approval check to a workflow', detail: 'Without it, VaultGate can show who may approve but cannot stop an approval.', fix: 'workflow' },
    verification.ok
      ? { id: 'chain', status: 'done', title: 'Receipt chain intact', detail: `${receipts.length} record(s) verified.` }
      : { id: 'chain', status: 'todo', title: 'Receipt chain is broken', detail: `Broken at #${verification.brokenAt}. See Approvals → Receipt chain.`, fix: 'chain' },
    config.auditSpaceKey
      ? { id: 'space', status: 'done', title: 'Audit Room space set', detail: `Confluence space ${config.auditSpaceKey}.` }
      : { id: 'space', status: 'todo', title: 'Choose a Confluence space for audit pages', detail: 'Needed to publish the Audit Room, CAB agendas and audit responses.', fix: 'settings:audit' },
    hasSecret
      ? { id: 'secret', status: 'done', title: 'Code evidence secret set', detail: 'Your CI can send signed pull-request facts.' }
      : { id: 'secret', status: config.codeEvidenceMinRisk === 'NEVER' ? 'optional' : 'todo', title: 'Generate the code evidence secret', detail: config.codeEvidenceMinRisk === 'NEVER' ? 'Optional: code evidence is not required by your settings.' : `Releases at ${config.codeEvidenceMinRisk || 'HIGH'} risk and above need signed code evidence.`, fix: 'settings:code' },
    !config.changeAutopilot
      ? { id: 'cab', status: 'optional', title: 'Change Autopilot is off', detail: 'Optional: turn it on to let verified standard changes skip the CAB.', fix: 'settings:change' }
      : (config.cabMembers || []).length
        ? { id: 'cab', status: 'done', title: 'CAB members set', detail: `${config.cabMembers.length} member(s).` }
        : { id: 'cab', status: 'todo', title: 'Add CAB members', detail: 'Change Autopilot is on, so NORMAL changes need a CAB member and are blocked until one is added.', fix: 'settings:people' },
    !anchor
      ? { id: 'anchor', status: 'optional', title: 'Chain not anchored in Confluence yet', detail: 'Optional: an independent copy of the chain head in Confluence. Done weekly once an Audit Room space is set, or now from Approvals → Receipt chain.', fix: 'chain' }
      : anchor.ok
        ? { id: 'anchor', status: 'done', title: 'Chain anchored in Confluence', detail: `Receipt #${anchor.seq} matches the Confluence anchor.` }
        : { id: 'anchor', status: 'todo', title: 'Chain does not match its Confluence anchor', detail: anchor.reason, fix: 'chain' },
    twgConnected
      ? { id: 'twg', status: 'done', title: 'Teamwork Graph connected', detail: 'Release status is visible in Rovo search.' }
      : { id: 'twg', status: 'optional', title: 'Teamwork Graph not connected', detail: 'Optional: Atlassian Administration → Apps → Connected apps → VaultGate → Connections → Connect.' },
  ];

  // Recent activity: approvals, bypasses and blocks, newest first.
  const recent = [
    ...receipts.filter((r) => r.kind !== 'CONFIG_CHANGE' && r.kind !== 'SELF_TEST' && r.kind !== 'REDACTION').slice(-15).map((r) => ({
      at: r.approvedAt,
      kind: r.kind === 'BYPASS' ? 'bypass' : 'approved',
      issueKey: r.issueKey,
      who: r.approverId || null,
      text: r.kind === 'BYPASS' ? `moved to an approval status without the VaultGate check (record #${r.seq})` : `approved · receipt #${r.seq}${r.kind === 'BREAK_GLASS' ? ' · emergency override' : ''}`,
    })),
    ...blocks.filter((b) => b.reason !== 'BYPASS').slice(-15).map((b) => ({
      at: b.at,
      kind: 'blocked',
      issueKey: b.issueKey,
      who: b.approverId || null,
      text: `stopped: ${BLOCK_REASON_TEXT[b.reason] || b.reason}${b.watchOnly ? ' (watch-only, not enforced)' : ''}`,
    })),
  ].filter((x) => x.at).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 10);

  // Alerts that need a person.
  const alerts = [];
  if (!verification.ok) alerts.push({ level: 'error', text: `The receipt chain is broken at #${verification.brokenAt}. Someone may have changed a stored record.` });
  if (anchor && !anchor.ok) alerts.push({ level: 'error', text: `Chain anchor mismatch: ${anchor.reason}` });
  if (bypasses.length) alerts.push({ level: 'error', text: `${bypasses.length} approval(s) skipped VaultGate. Check the workflow of those projects.` });
  const overdue = breakGlass.filter((g) => !g.reviewedAt && g.deadline && Date.parse(g.deadline) < now.getTime());
  if (overdue.length) alerts.push({ level: 'warning', text: `${overdue.length} emergency override review(s) are overdue.` });
  if (proposal) alerts.push({ level: 'warning', text: 'A settings change is waiting for a second admin.' });

  const done = setup.filter((s) => s.status === 'done').length;
  const todo = setup.filter((s) => s.status === 'todo').length;
  return {
    tiles,
    setup,
    setupProgress: { done, total: setup.length, todo },
    recent,
    alerts,
    headline: !verification.ok
      ? 'Attention needed: the receipt chain is broken'
      : todo
        ? `VaultGate is almost ready: ${todo} setup step${todo === 1 ? '' : 's'} left`
        : 'VaultGate is protecting your releases',
    tone: !verification.ok || bypasses.length ? 'danger' : todo ? 'warning' : 'success',
  };
}

/* ============================== storage ============================== */

/** Note that the approval check ran (called by the workflow validator). */
export async function noteCheckRun(issueKey, projectKey, now = new Date()) {
  const at = now.toISOString();
  const runs = (await kvs.get('check-runs')) || { count: 0, projects: {} };
  runs.count += 1;
  runs.last = { issueKey, at };
  if (projectKey) runs.projects[projectKey] = at;
  await kvs.set('check-runs', runs);
}

export async function getCheckRuns() {
  return kvs.get('check-runs');
}
