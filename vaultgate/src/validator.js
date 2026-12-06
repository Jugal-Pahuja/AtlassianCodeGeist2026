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
import { getConfig } from './lib/config.js';
import { assess, decide, recordSignoff, enqueueFrozen, logBlock } from './lib/gate.js';
import { savePending } from './lib/receipts.js';
import { getUser } from './lib/jira.js';
import { currentCommit } from './lib/shipcheck.js';

export async function validate(args) {
  const issueKey = args.issue?.key;
  const approverId = args.user?.accountId;
  const config = await getConfig();
  const now = new Date();

  try {
    if (!issueKey || !approverId) {
      return { result: false, errorMessage: 'VaultGate could not identify the ticket or the approver.' };
    }

    const [a, approver] = await Promise.all([assess(issueKey, config, now), getUser(approverId)]);
    // F26: apps, bots and AI agents have an accountType other than "atlassian".
    const approverIsAgent = Boolean(approver?.accountType && approver.accountType !== 'atlassian');
    const d = decide(a, approverId, config, now, { approverIsAgent });

    let watchOnlyBlock = null;
    if (!d.allowed) {
      if (d.recordSignoff) await recordSignoff(issueKey, a.evidence.root.contentHash, approverId, now);
      if (d.reason !== 'QUORUM') {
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
      approvedCommit: await currentCommit(issueKey, a.evidence.root.text),
      watchOnlyBlock,
    });
    return { result: true };
  } catch (error) {
    console.error(`VaultGate: check failed for ${issueKey}: ${error.message}`);
    if (config.failClosed && !config.watchOnly) {
      return {
        result: false,
        errorMessage: 'VaultGate could not finish its safety check, so the approval was paused (fail-closed). Please try again in a moment.',
      };
    }
    return { result: true };
  }
}
