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
import { getConfig } from './lib/config.js';
import { appendReceipt, getActive, getReceipt, takePending, deactivate } from './lib/receipts.js';
import { addDrift, transitionState, setState } from './lib/state.js';
import { addAppComment, adf } from './lib/jira.js';
import { unique } from './lib/util.js';
import { kvs } from '@forge/kvs';
import { ruleTagsFor } from './lib/packs.js';
import { clearSignoffs, assess } from './lib/gate.js';
import { markBreakGlassUsed } from './lib/breakglass.js';
import { findApprovers, handoverNote } from './lib/approvers.js';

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
  };
  // F24: which rules/laws this receipt is evidence for.
  receipt.ruleTags = ruleTagsFor(receipt, config.activePacks);
  return receipt;
}

async function handleApproval(event, config) {
  const pending = await takePending(event.issue.id);
  if (!pending) return false;
  // Only the person the validator checked may complete this approval.
  if (event.atlassianId && pending.approverId !== event.atlassianId) {
    console.warn(`VaultGate: pending approval on ${event.issue.key} was for a different user; ignored.`);
    return false;
  }
  const receipt = await appendReceipt(buildReceipt(pending, event, config));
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

/** Ticket content edited while an approval is active -> drift. */
async function handleTicketEdit(event, config) {
  const active = await getActive();
  const seq = active[event.issue.key];
  if (!seq) return;
  const ignored = new Set((config.ignoredFields || []).map((f) => f.toLowerCase()));
  // Comments and VaultGate's own writes are not "editing the approved work".
  const changed = event.changelog.items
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
    await addAppComment(event.issue.key, [
      adf.paragraph(adf.text('⚠️ '), adf.bold('VaultGate: changed after approval.'), adf.text(' '), ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]), adf.text(` changed ${changed.join(', ')} after receipt #${seq} was issued. This release needs re-approval.`)),
    ]);
  }
}

export async function onIssueUpdated(event) {
  if (event.selfGenerated) return; // ignore VaultGate's own comments/properties
  const config = await getConfig();
  const statusChanged = event.changelog?.items?.some((i) => i.fieldId === 'status' || i.field === 'status');

  if (statusChanged) {
    const approved = await handleApproval(event, config);
    if (approved) return;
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
      await addAppComment(issueKey, [
        adf.paragraph(
          adf.text('⚠️ '), adf.bold('VaultGate: spec changed after approval.'), adf.text(' '),
          ...(event.atlassianId ? [adf.mention(event.atlassianId)] : [adf.text('Someone')]),
          adf.text(` edited "${approvedPage.title}" (approved v${approvedPage.version}, now v${newVersion}). Open the VaultGate panel to see exactly what changed.`),
        ),
      ]);
    }
  }
}
