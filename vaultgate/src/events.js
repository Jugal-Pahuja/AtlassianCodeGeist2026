/**
 * Product event handlers.
 *
 *  - Jira "issue updated":
 *      1. Approval completed  -> write the receipt (F3).
 *      2. Ticket edited after approval -> record drift (F4).
 *      3. Ticket moved to a "done" status -> mark as shipped.
 *  - Confluence "page updated":
 *      linked spec edited after approval -> record drift with versions (F4).
 */
import { getConfig } from './lib/rules/config.js';
import { appendReceipt, getActive, getReceipt, peekPending, clearPending, deactivate, getGuardedStatuses, getReceiptsForIssue } from './lib/record/receipts.js';
import { addDrift, transitionState, setState, getState } from './lib/rules/state.js';
import { addAppComment, adf, transitionIssueToStatus } from './lib/atlassian/jira.js';
import { unique } from './lib/rules/util.js';
import { kvs } from '@forge/kvs';
import { ruleTagsFor } from './lib/record/packs.js';
import { clearSignoffs, assess, logBlock } from './lib/rules/gate.js';
import { markBreakGlassUsed } from './lib/change/breakglass.js';
import { findApprovers, handoverNote } from './lib/change/approvers.js';
import { reviewObservations } from './lib/change/review.js';

/** Build the permanent receipt from the validator's snapshot. */
function buildReceipt(pending, event, config = {}) {
  const ev = pending.evidence;
  const statusItem = event.changelog.items.find((i) => i.fieldId === 'status' || i.field === 'status');
  const receipt = {
    version: 3,
    kind: pending.kind || 'NORMAL', // NORMAL | BREAK_GLASS (F7)
    issueKey: ev.root.key,
    issueId: ev.root.id,
    projectKey: ev.root.projectKey,
    summary: ev.root.summary,
    approverId: pending.approverId,
    ownerId: ev.root.assigneeId || ev.root.creatorId,
    approvedAt: event.eventCreatedDate || new Date().toISOString(),
    checkedAt: pending.checkedAt,
    transition: { from: statusItem?.fromString, to: statusItem?.toString },
    evidence: {
      depth: ev.depth,
      ticket: { key: ev.root.key, contentHash: ev.root.contentHash, updated: ev.root.updated },
      pages: ev.pages.map((p) => ({ id: p.id, title: p.title, version: p.version, bodyHash: p.bodyHash, ok: p.ok, hop: p.hop, viaIssue: p.viaIssue })),
      issues: ev.issues.map((i) => ({ key: i.key, hop: i.hop, relation: i.relation })),
      code: ev.code,
      involved: unique(ev.involvement.map((i) => i.accountId)),
      // Parts that could not be read when it was approved (warn-only mode).
      unchecked: ev.unchecked || [],
    },
    warnings: pending.warnings || [],
    // Part B facts, frozen into the fingerprint:
    risk: pending.risk || null, // F12
    signoffs: pending.signoffs || [pending.approverId],
    precheck: pending.precheck || [], // F10
    contractors: pending.contractors || [], // F14
    breakGlass: pending.breakGlass ? { // F7
      reason: pending.breakGlass.reason,
      incidentKey: pending.breakGlass.incidentKey,
      reviewKey: pending.breakGlass.reviewKey,
      deadline: pending.breakGlass.deadline,
    } : null,
    aiChanges: (ev.aiChanges || []).map((c) => ({ requestedBy: c.requestedBy, tool: c.tool, files: c.files, at: c.at })), // F8
    // Parts C/D, also frozen into the fingerprint:
    approvedCommit: pending.approvedCommit || null, // F19
    promises: pending.promises || {}, // F23
    tags: [...(ev.root.labels || []), ...(ev.root.components || [])], // F22 matching
    agents: ev.agents || [], // F26
    watchOnlyBlock: pending.watchOnlyBlock || null, // F16 watch-only mode
    // Change Autopilot: the lane this release was approved in, and the
    // timestamps for the lead-time metric.
    lane: pending.lane || null,
    createdAt: pending.createdAt || null,
    // Which Jira changelog entry this receipt is for (stops a re-delivered
    // event from being mistaken for a bypass).
    changelogId: event.changelog?.id || null,
    // Review Room: what each signer reviewed, and plain observations for
    // auditors (never penalties).
    reviews: pending.reviews || {},
    reviewObservations: reviewObservations(pending.reviews || {}, pending.risk?.level, config),
    // Teamwork Graph: shared Atlassian teams (observation only, never a block).
    teamOverlap: pending.teamOverlap || {},
  };
  // F24: which rules/laws this receipt is evidence for.
  receipt.ruleTags = ruleTagsFor(receipt, config.activePacks);
  return receipt;
}

async function handleApproval(event, config) {
  // Hard lock "no approval without a receipt": the snapshot is only cleared
  // AFTER the receipt is safely written.
  const pending = await peekPending(event.issue.id);
  if (!pending) return false;
  // Only the person the validator checked may complete this approval.
  if (event.atlassianId && pending.approverId !== event.atlassianId) {
    console.warn(`VaultGate: pending approval on ${event.issue.key} was for a different user; ignored.`);
    return false;
  }
  // ...and only for the move VaultGate actually checked. If another validator
  // refused the approval, the leftover snapshot must not turn a later,
  // different status change (e.g. back to "In Progress") into an approval.
  const statusItem = (event.changelog?.items || []).find((i) => i.fieldId === 'status' || i.field === 'status');
  const movedTo = statusItem?.to ? String(statusItem.to) : null;
  const checkedFor = pending.transition?.to?.id ? String(pending.transition.to.id) : null;
  if (movedTo && checkedFor && movedTo !== checkedFor) {
    console.warn(`VaultGate: ${event.issue.key} moved to status ${movedTo}, but the approval was checked for status ${checkedFor}; no receipt written.`);
    return false;
  }
  const receipt = await appendReceipt(buildReceipt(pending, event, config));
  await clearPending(event.issue.id);
  const emergency = receipt.kind === 'BREAK_GLASS';
  const state = emergency ? 'TEMPORARY' : 'CLEARED';
  await setState(receipt.issueKey, {
    state,
    receiptSeq: receipt.seq,
    risk: receipt.risk?.level,
    reviewKey: receipt.breakGlass?.reviewKey,
    drift: [],
    history: [{ from: null, to: state, at: receipt.approvedAt, note: `Receipt #${receipt.seq}${emergency ? ' (break-glass)' : ''}` }],
  });
  await clearSignoffs(receipt.issueKey);
  if (emergency) await markBreakGlassUsed(receipt.issueKey, receipt.breakGlass.reviewKey, receipt.seq);

  const pageCount = receipt.evidence.pages.filter((p) => p.ok).length;
  const warn = receipt.warnings.find((w) => w.rule === 'RS-1');
  await addAppComment(receipt.issueKey, [
    emergency
      ? adf.paragraph(adf.text('🚨 '), adf.bold(`VaultGate receipt #${receipt.seq} — EMERGENCY OVERRIDE`), adf.text(' by '), adf.mention(receipt.approverId), adf.text(`. Marked TEMPORARY until review ticket ${receipt.breakGlass.reviewKey} is done.`))
      : adf.paragraph(
        adf.text('🔒 '), adf.bold(`VaultGate receipt #${receipt.seq}`), adf.text(' — independent approval by '),
        ...receipt.signoffs.flatMap((id, i) => [...(i ? [adf.text(', ')] : []), adf.mention(id)]),
        adf.text(receipt.risk ? ` (risk ${receipt.risk.level}).` : '.'),
      ),
    adf.paragraph(adf.text(`Locked: this ticket + ${pageCount} linked doc(s). Fingerprint `), adf.code(receipt.hash.slice(0, 16)), adf.text(', chained to receipt #' + (receipt.seq - 1 || 'genesis') + '.')),
    ...(warn ? [adf.paragraph(adf.text(`⚠️ ${warn.detail}`))] : []),
    ...(receipt.watchOnlyBlock ? [adf.paragraph(adf.text('👁 '), adf.bold('Watch-only mode:'), adf.text(` VaultGate would have BLOCKED this approval (${receipt.watchOnlyBlock.reason}). It was allowed because enforcement is off.`))] : []),
    ...(receipt.approvedCommit ? [adf.paragraph(adf.text('Approved commit '), adf.code(receipt.approvedCommit.slice(0, 12)), adf.text(' — the deploy will be checked against it.'))] : []),
  ]);
  console.log(`VaultGate: receipt #${receipt.seq} written for ${receipt.issueKey}.`);
  return true;
}

/**
 * Hard lock "no silent approval": the ticket moved into a status that
 * VaultGate guards, but no validator snapshot exists. That means the
 * approval did NOT go through VaultGate (for example the validator was
 * removed from the workflow, or a different transition was used).
 *
 * The bypass itself is written into the tamper-proof chain as a BYPASS
 * record (so it can never be hidden), the ticket is flagged, and an alert
 * comment is posted. Returns true when a bypass was recorded.
 */
async function detectBypass(event) {
  const item = (event.changelog?.items || []).find((i) => i.fieldId === 'status' || i.field === 'status');
  const toId = item?.to ? String(item.to) : null;
  if (!toId) return false;
  const guarded = await getGuardedStatuses();
  if (!guarded.includes(toId)) return false;

  // A re-delivered event for an approval we already recorded is not a bypass.
  const changelogId = event.changelog?.id || null;
  const existing = await getReceiptsForIssue(event.issue.key);
  if (changelogId && existing.some((r) => r.changelogId === changelogId)) return false;

  const at = event.eventCreatedDate || new Date().toISOString();
  const receipt = await appendReceipt({
    version: 1,
    kind: 'BYPASS',
    issueKey: event.issue.key,
    issueId: event.issue.id,
    projectKey: event.issue.fields?.project?.key || null,
    summary: event.issue.fields?.summary || '',
    approverId: event.atlassianId || null,
    ownerId: null,
    approvedAt: at,
    transition: { from: item.fromString, to: item.toString, toId },
    changelogId,
    signoffs: [],
    evidence: { involved: [], pages: [], issues: [] },
    warnings: [],
  }, { trackApproval: false });
  await setState(event.issue.key, {
    state: 'BYPASSED',
    receiptSeq: receipt.seq,
    drift: [],
    history: [{ from: null, to: 'BYPASSED', at, note: `Bypass record #${receipt.seq}` }],
  });
  await logBlock({ issueKey: event.issue.key, projectKey: event.issue.fields?.project?.key || null, reason: 'BYPASS', approverId: event.atlassianId || null, at });
  await addAppComment(event.issue.key, [
    adf.paragraph(
      adf.text('🚫 '), adf.bold('VaultGate: approved WITHOUT the VaultGate check.'), adf.text(' '),
      ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]),
      adf.text(` moved this ticket to "${item.toString || 'an approval status'}" but VaultGate never checked it. This is recorded permanently as bypass record #${receipt.seq}. Ask a Jira admin to check the workflow.`),
    ),
  ]);
  console.warn(`VaultGate: BYPASS on ${event.issue.key} (record #${receipt.seq}).`);
  return true;
}

/**
 * F4 re-approval: an approved release was changed, so its approval no longer
 * covers what will ship. When the admin setting "reopenOnDrift" is on (the
 * default), move the ticket back to the status it was in just before it was
 * approved, and retire the old receipt as the "current" approval.
 *
 * The old receipt is NOT changed or deleted (that would break the chain); it
 * simply stops being the active approval. Anyone independent can then approve
 * again, including the previous approver if they did not make the change
 * (separation of duties already blocks whoever edited it).
 *
 * Returns the status name the ticket was moved to, or null if it stayed put.
 */
async function sendBackForReapproval(issueKey, seq, config) {
  if (config.reopenOnDrift === false) return null;
  const receipt = await getReceipt(seq);
  // The approval transition was recorded in the receipt: "from" is where it came from.
  const backTo = receipt?.transition?.from;
  if (!backTo) return null;
  let moved = null;
  try {
    moved = await transitionIssueToStatus(issueKey, backTo);
  } catch (error) {
    console.warn(`VaultGate: could not move ${issueKey} back to "${backTo}": ${error.message}`);
  }
  if (!moved) return null;
  // The old receipt stops being the active approval for this ticket.
  await deactivate(issueKey);
  const current = await getState(issueKey);
  await setState(issueKey, {
    ...(current || { drift: [] }),
    state: 'REOPENED',
    receiptSeq: seq,
    movedTo: moved.to,
    withdrawn: null,
    since: new Date().toISOString(),
    history: [...((current && current.history) || []), { from: current?.state || null, to: 'REOPENED', at: new Date().toISOString(), note: `Moved back to "${moved.to}" for re-approval` }].slice(-50),
  });
  return moved.to;
}


/** One sentence for the drift comment: was the ticket sent back or not? */
function reapprovalNote(movedTo) {
  return movedTo
    ? `It was moved back to "${movedTo}" and needs a fresh independent approval.`
    : 'This release needs re-approval.';
}

/** Ticket content edited while an approval is active -> drift. */
async function handleTicketEdit(event, config) {
  const active = await getActive();
  const seq = active[event.issue.key];
  if (!seq) return;
  const ignored = new Set((config.ignoredFields || []).map((f) => f.toLowerCase()));
  // Comments and VaultGate's own writes are not "editing the approved work".
  const changed = (event.changelog?.items || [])
    .map((i) => i.field)
    .filter((f) => f && !ignored.has(String(f).toLowerCase()));
  if (!changed.length) return;
  const isNew = await addDrift(event.issue.key, {
    type: 'ticket',
    summary: `Ticket changed after approval (${changed.join(', ')})`,
    fields: changed,
    by: event.atlassianId,
    at: event.eventCreatedDate || new Date().toISOString(),
    changelogId: event.changelog.id,
    receiptSeq: seq,
  });
  if (isNew) {
    const movedTo = await sendBackForReapproval(event.issue.key, seq, config);
    await addAppComment(event.issue.key, [
      adf.paragraph(adf.text('⚠️ '), adf.bold('VaultGate: changed after approval.'), adf.text(' '), ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]), adf.text(` changed ${changed.join(', ')} after receipt #${seq} was issued. ${reapprovalNote(movedTo)}`)),
    ]);
  }
}

/**
 * An approved ticket was moved BACKWARDS (to a "to do" status such as
 * Backlog, or back to the status it was approved from). Moving it back is
 * allowed (someone found a problem), but the old approval must stop
 * counting: otherwise the work could be changed and pushed forward again
 * under the old receipt. The receipt itself stays in the chain as history.
 * Moving forward (e.g. to Done or an in-release status) keeps the approval.
 * Returns true when the approval was withdrawn.
 */
async function handlePulledBack(event) {
  const issueKey = event.issue.key;
  const seq = (await getActive())[issueKey];
  if (!seq) return handleBypassPulledBack(event);
  const item = (event.changelog?.items || []).find((i) => i.fieldId === 'status' || i.field === 'status');
  if (!item) return false;
  const toId = item.to ? String(item.to) : null;
  if (toId && (await getGuardedStatuses()).includes(toId)) return false;
  const category = event.issue.fields?.status?.statusCategory?.key;
  if (category === 'done') return false;
  const receipt = await getReceipt(seq);
  const approvedFrom = String(receipt?.transition?.from || '').toLowerCase();
  const movedTo = item.toString || event.issue.fields?.status?.name || 'an earlier status';
  const backwards = category === 'new' || (approvedFrom && approvedFrom === String(movedTo).toLowerCase());
  if (!backwards) return false;

  const at = event.eventCreatedDate || new Date().toISOString();
  await deactivate(issueKey);
  const current = await getState(issueKey);
  await setState(issueKey, {
    ...(current || { drift: [] }),
    state: 'REOPENED',
    receiptSeq: seq,
    movedTo,
    since: at,
    withdrawn: { by: event.atlassianId || null, from: item.fromString || null, to: movedTo, at },
    history: [...((current && current.history) || []), { from: current?.state || null, to: 'REOPENED', at, note: `Approval withdrawn: moved back to "${movedTo}"` }].slice(-50),
  });
  await addAppComment(issueKey, [
    adf.paragraph(
      adf.text('↩️ '), adf.bold('VaultGate: approval withdrawn.'), adf.text(' '),
      ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]),
      adf.text(` moved this ticket back to "${movedTo}", so receipt #${seq} no longer counts. It needs a fresh independent approval before it can ship.`),
    ),
  ]);
  return true;
}

/**
 * A BYPASSED ticket (approved without VaultGate) that is moved out of the
 * approval status is no longer approved at all: show it as needing a fresh
 * independent approval again. The BYPASS record stays in the chain forever.
 */
async function handleBypassPulledBack(event) {
  const issueKey = event.issue.key;
  const current = await getState(issueKey);
  if (current?.state !== 'BYPASSED') return false;
  const item = (event.changelog?.items || []).find((i) => i.fieldId === 'status' || i.field === 'status');
  if (!item) return false;
  const toId = item.to ? String(item.to) : null;
  if (toId && (await getGuardedStatuses()).includes(toId)) return false;
  if (event.issue.fields?.status?.statusCategory?.key === 'done') return false;

  const at = event.eventCreatedDate || new Date().toISOString();
  const movedTo = item.toString || event.issue.fields?.status?.name || 'an earlier status';
  await setState(issueKey, {
    ...current,
    state: 'REOPENED',
    movedTo,
    since: at,
    withdrawn: { by: event.atlassianId || null, from: item.fromString || null, to: movedTo, at },
    history: [...(current.history || []), { from: 'BYPASSED', to: 'REOPENED', at, note: `Moved back to "${movedTo}" after bypass record #${current.receiptSeq}` }].slice(-50),
  });
  return true;
}

export async function onIssueUpdated(event) {
  if (event.selfGenerated) return; // ignore VaultGate's own comments/properties
  const config = await getConfig();
  const statusChanged = event.changelog?.items?.some((i) => i.fieldId === 'status' || i.field === 'status');

  if (statusChanged) {
    const approved = await handleApproval(event, config);
    if (approved) return;
    // Hard lock: reached a guarded (approval) status without VaultGate?
    if (await detectBypass(event)) return;
    // Pulled back (e.g. to Backlog) while approved -> the approval is withdrawn.
    if (await handlePulledBack(event)) return;
    // Moved to a "done" status while approved -> shipped; the approval is used up.
    if (event.issue.fields?.status?.statusCategory?.key === 'done') {
      const active = await getActive();
      if (active[event.issue.key]) {
        await deactivate(event.issue.key);
        await transitionState(event.issue.key, 'SHIPPED', 'Moved to a done status');
      }
    }
  }
  await handleTicketEdit(event, config);
  try {
    await maybeFastLane(event, config);
  } catch (error) {
    console.warn(`VaultGate fast lane skipped for ${event.issue.key}: ${error.message}`);
  }
}

/**
 * F11 Fast Lane: when someone edits a release and the pre-check turns fully
 * green (and the risk is not Critical), ping the best independent approver
 * straight away with a handover note. Happens once per ticket.
 */
const CONTENT_FIELDS = new Set(['description', 'summary', 'labels', 'link', 'component', 'remotelink', 'remoteissuelink']);
async function maybeFastLane(event, config) {
  if (!config.fastLane) return;
  const touched = (event.changelog?.items || [])
    .some((i) => CONTENT_FIELDS.has(String(i.field || '').toLowerCase().replace(/\s/g, '')));
  if (!touched) return;
  const key = event.issue.key;
  if (await kvs.get(`fastlane:${key}`)) return; // only once
  if ((await getActive())[key]) return; // already approved
  if (event.issue.fields?.status?.statusCategory?.key === 'done') return;

  const a = await assess(key, config);
  if (!a.precheck.green || a.risk.level === 'CRITICAL') return;
  const [best] = await findApprovers({ issueKey: key, evidence: a.evidence, config, limit: 1 });
  if (!best) return;
  await kvs.set(`fastlane:${key}`, { approverId: best.accountId, at: new Date().toISOString() });
  await addAppComment(key, [
    adf.paragraph(
      adf.text('⚡ '), adf.bold('VaultGate Fast Lane:'), adf.text(' the pre-check is fully green. '),
      adf.mention(best.accountId), adf.text(` you are the best independent approver for this release (${best.why}).`),
    ),
    ...handoverNote(a.evidence, a.risk, a.precheck).split('\n').map((line) => adf.paragraph(adf.text(line))),
  ]);
}

export async function onPageUpdated(event) {
  const pageId = String(event.content?.id || '');
  const newVersion = event.content?.version?.number;
  if (!pageId || !newVersion) return;

  // F18 Rule Change Radar: one of the bank's rule/policy pages changed.
  const config = await getConfig();
  if ((config.rulePageIds || []).includes(pageId)) {
    const alerts = (await kvs.get('radar-alerts')) || [];
    if (!alerts.some((a) => a.pageId === pageId && a.version === newVersion)) {
      alerts.push({ pageId, version: newVersion, title: event.content?.title || `Page ${pageId}`, by: event.atlassianId || null, at: event.eventCreatedDate || new Date().toISOString(), status: 'NEW' });
      await kvs.set('radar-alerts', alerts.slice(-100));
    }
  }

  const issueKeys = (await kvs.get(`page-index:${pageId}`)) || [];
  if (!issueKeys.length) return;
  const active = await getActive();

  for (const issueKey of issueKeys) {
    const seq = active[issueKey];
    if (!seq) continue;
    const receipt = await getReceipt(seq);
    const approvedPage = receipt?.evidence?.pages?.find((p) => p.id === pageId);
    if (!approvedPage || !(newVersion > approvedPage.version)) continue;

    const isNew = await addDrift(issueKey, {
      type: 'page',
      summary: `"${approvedPage.title}" edited after approval (v${approvedPage.version} → v${newVersion})`,
      pageId,
      title: approvedPage.title,
      approvedVersion: approvedPage.version,
      newVersion,
      by: event.atlassianId,
      at: event.eventCreatedDate || new Date().toISOString(),
      receiptSeq: seq,
    });
    if (isNew) {
      const movedTo = await sendBackForReapproval(issueKey, seq, config);
      await addAppComment(issueKey, [
        adf.paragraph(
          adf.text('⚠️ '), adf.bold('VaultGate: spec changed after approval.'), adf.text(' '),
          ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]),
          adf.text(` edited "${approvedPage.title}" (approved v${approvedPage.version}, now v${newVersion}). ${reapprovalNote(movedTo)} Open the VaultGate panel to see exactly what changed.`),
        ),
      ]);
    }
  }
}
