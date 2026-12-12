/**
 * F1 + Parts B–D — The release gate as a Jira workflow validator.
 *
 * An admin adds "VaultGate: independent approver" to the approval transition.
 * Jira calls `validate` every time someone tries that transition. If we
 * return `result: false`, Jira refuses it and shows our message.
 *
 * The decision itself lives in lib/gate.js (shared with the panel and the
 * MCP tools). This file only adds the side effects:
 *   - QUORUM: the approver's sign-off is RECORDED, then the transition is
 *     refused until enough of the right people have signed (F12, F14).
 *   - FREEZE: the person is queued and told when the freeze lifts (F13).
 *   - any real block is logged for the leadership risk board (F27).
 *   - WATCH-ONLY mode (F16): nothing is ever refused; VaultGate only records
 *     what it WOULD have blocked, so a bank can trial it with zero risk.
 *   - allowed: a snapshot is saved; events.js turns it into a receipt.
 */
import { kvs } from '@forge/kvs';
import { getConfig } from './lib/rules/config.js';
import { assess, decide, recordSignoff, enqueueFrozen, logBlock } from './lib/rules/gate.js';
import { savePending, markGuardedStatus } from './lib/record/receipts.js';
import { getUser } from './lib/atlassian/jira.js';
import { currentCommit } from './lib/change/shipcheck.js';
import { getReviewRecord, summarizeReview, reviewFingerprint } from './lib/change/review.js';
import { getBreakGlassLog } from './lib/change/breakglass.js';
import { noteCheckRun } from './lib/reports/setup.js';

export async function validate(args) {
  const issueKey = args.issue?.key;
  const approverId = args.user?.accountId;
  const config = await getConfig();
  const now = new Date();

  try {
    if (!issueKey || !approverId) {
      return { result: false, errorMessage: 'VaultGate could not identify the ticket or the approver.' };
    }

    // F7: a break-glass review ticket (created by VaultGate) is not a release,
    // so the release checks (pre-check, SoD, quorum...) do not apply to it.
    // It is completed by moving it to Done, never approved.
    const review = (await getBreakGlassLog()).find((e) => e.reviewKey === issueKey);
    if (review) {
      return {
        result: false,
        errorMessage: `VaultGate: ${issueKey} is the emergency-override review for ${review.issueKey}, not a release, so it is not approved. Next: review what happened on ${review.issueKey}, then move ${issueKey} to Done.`,
      };
    }

    // Hard lock "no approval without a receipt": remember which status this
    // transition leads to, so the bypass detector (events.js) can spot a
    // ticket that reaches it WITHOUT passing this check.
    await markGuardedStatus(args.transition?.to?.id);
    // For the admin Home setup checklist ("approval check is active").
    // Statistics only: a failure here must never block or allow anything.
    try {
      await noteCheckRun(issueKey, String(issueKey).split('-')[0], now);
    } catch (error) {
      console.warn(`VaultGate: could not note the check run: ${error.message}`);
    }

    const [a, approver] = await Promise.all([assess(issueKey, config, now), getUser(approverId)]);
    // F26: apps, bots and AI agents have an accountType other than "atlassian".
    const approverIsAgent = Boolean(approver?.accountType && approver.accountType !== 'atlassian');
    let d = decide(a, approverId, config, now, { approverIsAgent });

    // Review Room. Each signer's review record goes into the receipt. Only
    // when the bank has switched on "requireReviewRoom" does a missing or
    // outdated review stop the approval (it is off by default).
    const fingerprint = reviewFingerprint(a.evidence);
    const reviewOf = async (id) => summarizeReview(await getReviewRecord(issueKey, id), fingerprint);
    const myReview = await reviewOf(approverId);
    if (config.requireReviewRoom && (d.allowed || d.recordSignoff) && !(myReview.opened && myReview.current)) {
      d = {
        allowed: false, kind: 'NORMAL', reason: 'REVIEW', sod: d.sod,
        message: myReview.opened
          ? 'VaultGate: the work changed since you reviewed it. Please open the Review Room in the VaultGate panel to see the current version, then approve again.'
          : 'VaultGate: please open the Review Room in the VaultGate panel to see exactly what you are approving, then approve again.',
      };
    }

    let watchOnlyBlock = null;
    if (!d.allowed) {
      if (d.recordSignoff) await recordSignoff(issueKey, a.evidence.root.contentHash, approverId, now);
      // QUORUM and CAB are "wait for more sign-offs", not violations.
      if (d.reason !== 'QUORUM' && d.reason !== 'CAB') {
        await logBlock({ issueKey, projectKey: a.evidence.root.projectKey, reason: d.reason, approverId, at: now.toISOString(), areas: a.risk.areas, watchOnly: config.watchOnly });
      }
      console.log(`VaultGate: ${d.reason} for ${approverId} on ${issueKey}${config.watchOnly ? ' (watch-only, not enforced)' : ''}.`);
      if (!config.watchOnly) {
        if (d.reason === 'FREEZE') await enqueueFrozen(issueKey, approverId, a.freeze, now);
        return { result: false, errorMessage: d.message };
      }
      watchOnlyBlock = { reason: d.reason, message: d.message };
    }

    await savePending(args.issue.id, {
      approverId,
      kind: d.allowed ? d.kind : 'NORMAL',
      checkedAt: now.toISOString(),
      transition: args.transition || null,
      evidence: a.evidence,
      warnings: d.sod?.warnings || [],
      risk: { level: a.risk.level, reasons: a.risk.reasons, needed: a.risk.needed },
      precheck: a.precheck.checks.map((c) => ({ id: c.id, ok: c.ok })),
      signoffs: d.quorum ? d.quorum.people : [approverId],
      contractors: a.contractors,
      breakGlass: d.kind === 'BREAK_GLASS' ? a.breakGlass : null,
      // F23: the promises signed by the approvers on record.
      promises: Object.fromEntries(Object.entries(a.promises || {}).filter(([id]) => (d.quorum ? d.quorum.people : [approverId]).includes(id))),
      // F19: which code is being approved.
      approvedCommit: (await currentCommit(issueKey, a.evidence.root.text)) || a.evidence.code?.latestMergeSha || null,
      watchOnlyBlock,
      // Change Autopilot lane, frozen into the receipt.
      lane: a.lane ? { lane: a.lane.lane, templateId: a.lane.template?.id || null, reasons: a.lane.reasons, autopilot: Boolean(config.changeAutopilot) } : null,
      // Lead-time metric: when the ticket was created.
      createdAt: a.evidence.root.created || null,
      // Review Room: what each signer reviewed, for the receipt.
      reviews: Object.fromEntries(await Promise.all((d.quorum ? d.quorum.people : [approverId]).map(async (id) => [id, id === approverId ? myReview : await reviewOf(id)]))),
      // Teamwork Graph: shared teams each signer saw in the panel (warning only, recorded for auditors).
      teamOverlap: Object.fromEntries((await Promise.all((d.quorum ? d.quorum.people : [approverId]).map(async (id) => [id, await kvs.get(`team-overlap:${issueKey}:${id}`)]))).filter(([, v]) => v)),
    });
    return { result: true };
  } catch (error) {
    console.error(`VaultGate: check failed for ${issueKey}: ${error.message}`);
    // Hard lock: config.failClosed is always true (locks.js). Only the
    // explicit watch-only trial mode never refuses.
    if (config.failClosed && !config.watchOnly) {
      return {
        result: false,
        errorMessage: 'VaultGate could not finish its safety check, so the approval was paused (fail-closed). Please try again in a moment.',
      };
    }
    return { result: true };
  }
}
