/**
 * F4 — Daily "smoke detector" sweep over every active approval.
 *
 *  - Ticket reached a done status      -> SHIPPED (approval used up)
 *  - Approval older than expiryDays     -> EXPIRED (can't be shipped silently weeks later)
 *  - Linked page newer than approved    -> DRIFT   (backstop in case an event was missed)
 *
 * Scheduled triggers run without a user, so everything here uses asApp().
 * It exits early when there are no active approvals, to keep cost near zero.
 */
import { getConfig } from './lib/rules/config.js';
import { getActive, getReceipt, deactivate } from './lib/record/receipts.js';
import { getState, transitionState, addDrift } from './lib/rules/state.js';
import { getIssue, addAppComment, adf } from './lib/atlassian/jira.js';
import { getPage } from './lib/atlassian/confluence.js';
import { daysSince } from './lib/rules/util.js';
import { kvs } from '@forge/kvs';
import { getBreakGlassLog } from './lib/change/breakglass.js';
import { activeFreeze } from './lib/rules/policy.js';
import { getReplay, replayStep } from './lib/reports/replay.js';
import { publishWeekly } from './lib/reports/board.js';
import { publishAnchor } from './lib/record/anchor.js';

export async function sweep() {
  const config = await getConfig();
  await followUpBreakGlass();
  const active = await getActive();
  const entries = Object.entries(active);
  if (!entries.length) return;

  for (const [issueKey, seq] of entries) {
    try {
      const receipt = await getReceipt(seq);
      if (!receipt) continue;

      const issue = await getIssue(issueKey);
      if (issue.fields?.status?.statusCategory?.key === 'done') {
        await deactivate(issueKey);
        await transitionState(issueKey, 'SHIPPED', 'Found in a done status by daily check');
        continue;
      }

      // Backstop drift check on linked pages.
      for (const page of receipt.evidence.pages.filter((p) => p.ok)) {
        try {
          const current = await getPage(page.id);
          const nowVersion = current.version?.number;
          if (nowVersion > page.version) {
            await addDrift(issueKey, {
              type: 'page',
              summary: `"${page.title}" edited after approval (v${page.version} → v${nowVersion})`,
              pageId: page.id,
              title: page.title,
              approvedVersion: page.version,
              newVersion: nowVersion,
              by: current.version?.authorId,
              at: current.version?.createdAt,
              receiptSeq: seq,
            });
          }
        } catch (error) {
          console.warn(`VaultGate sweep: page ${page.id}: ${error.message}`);
        }
      }

      const age = daysSince(receipt.approvedAt);
      if (age > config.expiryDays) {
        const state = await getState(issueKey);
        if (state?.state !== 'EXPIRED') {
          await deactivate(issueKey);
          await transitionState(issueKey, 'EXPIRED', `Not shipped within ${config.expiryDays} days`);
          await addAppComment(issueKey, [
            adf.paragraph(adf.text('⏰ '), adf.bold('VaultGate: approval expired.'), adf.text(` Receipt #${seq} is ${Math.floor(age)} days old and the release never shipped. Please re-approve before releasing.`)),
          ]);
        }
      }
    } catch (error) {
      console.error(`VaultGate sweep failed for ${issueKey}: ${error.message}`);
    }
  }
}

/* ------------------------------ Part B jobs ------------------------------ */

/**
 * F7 — follow up every break-glass override (runs in the daily sweep):
 *   review ticket done      -> release state TEMPORARY becomes CLEARED (reviewed)
 *   review past its deadline -> one escalation comment on both tickets
 */
export async function followUpBreakGlass(now = new Date()) {
  const log = await getBreakGlassLog();
  let changed = false;
  for (const entry of log.filter((e) => !e.reviewedAt)) {
    try {
      const review = await getIssue(entry.reviewKey);
      if (review.fields?.status?.statusCategory?.key === 'done') {
        entry.reviewedAt = now.toISOString();
        changed = true;
        const state = await getState(entry.issueKey);
        if (state?.state === 'TEMPORARY') {
          await transitionState(entry.issueKey, 'CLEARED', `Break-glass reviewed in ${entry.reviewKey}`);
        }
        await addAppComment(entry.issueKey, [adf.paragraph(adf.text('✅ '), adf.bold('VaultGate: emergency override reviewed'), adf.text(` in ${entry.reviewKey}. This release is no longer temporary.`))]);
      } else if (!entry.escalated && new Date(entry.deadline) < now) {
        entry.escalated = true;
        changed = true;
        const text = [adf.paragraph(adf.text('⏰ '), adf.bold('VaultGate: break-glass review is OVERDUE.'), adf.text(` ${entry.reviewKey} was due ${entry.deadline}. Security/compliance must review the emergency release ${entry.issueKey} now.`))];
        await addAppComment(entry.reviewKey, text);
        await addAppComment(entry.issueKey, text);
      }
    } catch (error) {
      console.warn(`VaultGate: break-glass follow-up ${entry.reviewKey}: ${error.message}`);
    }
  }
  if (changed) await kvs.set('breakglass-log', log);
}

/**
 * F13 — hourly: if the freeze has ended, tell everyone queued that the gate
 * is open again ("auto-unlock"). VaultGate does not move tickets itself,
 * because a real person must still be the approver on record.
 */
export async function unfreeze(now = new Date()) {
  const queue = (await kvs.get('freeze-queue')) || {};
  const keys = Object.keys(queue);
  if (!keys.length) return;
  const config = await getConfig();
  if (activeFreeze(config, now)) return;
  for (const issueKey of keys) {
    try {
      await addAppComment(issueKey, [adf.paragraph(
        adf.text('🔓 '), adf.bold('VaultGate: the release freeze has ended.'), adf.text(' '),
        ...queue[issueKey].people.flatMap((id) => [adf.mention(id), adf.text(' ')]),
        adf.text(`your approval was queued during "${queue[issueKey].freeze}". You can approve now.`),
      )]);
    } catch (error) {
      console.warn(`VaultGate: unfreeze notice for ${issueKey}: ${error.message}`);
    }
  }
  await kvs.delete('freeze-queue');
}

/**
 * Hourly job: freeze notices (F13) + keep an unfinished replay scan (F16)
 * moving in the background, a few releases per run so it stays cheap.
 */
export async function hourly(now = new Date()) {
  await unfreeze(now);
  try {
    const replay = await getReplay();
    if (replay && !replay.done) {
      const config = await getConfig();
      for (let i = 0; i < 5; i += 1) {
        const r = await replayStep(config);
        if (!r || r.done) break;
      }
    }
  } catch (error) {
    console.warn(`VaultGate replay step: ${error.message}`);
  }
}

/** F27: Monday plain-English risk summary written to Confluence. */
export async function weekly(now = new Date()) {
  const config = await getConfig();
  // Anchor the receipt chain head in Confluence (independent witness).
  if (config.auditSpaceKey) {
    try {
      await publishAnchor(config.auditSpaceKey, now);
    } catch (error) {
      console.warn(`VaultGate chain anchor: ${error.message}`);
    }
  }
  try {
    return await publishWeekly(config, now);
  } catch (error) {
    console.warn(`VaultGate weekly summary: ${error.message}`);
    return null;
  }
}

/**
 * Weekly personal data report: ask Atlassian which stored accounts were
 * closed and remove them (see lib/record/privacy.js). A failure (for
 * example a rate limit) is logged and simply retried next week.
 */
export async function privacyCheck() {
  try {
    const { runPrivacyCheck } = await import('./lib/record/privacy.js');
    const result = await runPrivacyCheck();
    if (result.closed) console.log(`VaultGate privacy: ${result.closed} closed account(s) removed (${result.receiptsCleaned} receipts, ${result.entriesCleaned} other records).`);
  } catch (error) {
    console.warn(`VaultGate privacy check failed, will retry next week: ${error?.message || error?.status || error}`);
  }
}
