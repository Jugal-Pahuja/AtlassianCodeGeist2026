/**
 * F7 — Emergency "break-glass".
 *
 * When production is down and no independent approver is reachable, one
 * engineer may override the rules — but only with a typed reason (or a linked
 * incident), and never silently:
 *   1. a review ticket is created with a deadline (default 24h),
 *   2. a short-lived token lets THAT person through the validator (2 hours),
 *   3. the receipt written at approval is marked BREAK_GLASS and the release
 *      state becomes TEMPORARY until the review ticket is done,
 *   4. the daily sweep escalates overdue reviews.
 */
import { kvs } from '@forge/kvs';
import { breakGlassAllowed, validateBreakGlassRequest } from '../rules/policy.js';
import {
  getIssue, pickIssueType, createIssue, linkIssues, addAppComment, adf, assertUserCanViewIssue,
} from '../atlassian/jira.js';

const TOKEN_HOURS = 2;

/** YYYY-MM-DD for the review deadline, in the bank's timezone. */
function dueDate(now, hours, offsetMinutes) {
  return new Date(now.getTime() + hours * 3600000 + offsetMinutes * 60000).toISOString().slice(0, 10);
}

export async function invokeBreakGlass({ issueKey, accountId, reason, incidentKey, config, now = new Date() }) {
  const allowed = breakGlassAllowed(config, accountId, now);
  if (!allowed.ok) throw new Error(allowed.reason);
  const req = validateBreakGlassRequest({ reason, incidentKey });
  if (!req.ok) throw new Error(req.reason);
  // The incident must be a real ticket the person can see.
  if (req.incidentKey) await assertUserCanViewIssue(req.incidentKey);

  const existing = await kvs.get(`breakglass:${issueKey}`);
  if (existing && new Date(existing.expiresAt) > now) {
    throw new Error(`Break-glass is already active on ${issueKey} (review ticket ${existing.reviewKey}).`);
  }

  const issue = await getIssue(issueKey);
  const projectKey = config.reviewProjectKey || issue.fields.project.key;
  const issuetypeId = await pickIssueType(projectKey);
  const deadline = new Date(now.getTime() + config.breakGlassReviewHours * 3600000).toISOString();

  const review = await createIssue({
    project: { key: projectKey },
    issuetype: { id: issuetypeId },
    summary: `Break-glass review: ${issueKey} — ${issue.fields.summary}`.slice(0, 250),
    labels: ['vaultgate-break-glass'],
    description: {
      type: 'doc',
      version: 1,
      content: [
        adf.paragraph(adf.bold('Emergency override used on '), adf.text(issueKey), adf.text(' by '), adf.mention(accountId), adf.text('.')),
        adf.paragraph(adf.bold('Reason: '), adf.text(req.reason || '(see incident)')),
        ...(req.incidentKey ? [adf.paragraph(adf.bold('Incident: '), adf.text(req.incidentKey))] : []),
        adf.paragraph(adf.text(`Review deadline: ${deadline}. An independent person must review this release and move this ticket to Done. Until then the release is marked TEMPORARY.`)),
      ],
    },
  }, { duedate: dueDate(now, config.breakGlassReviewHours, config.utcOffsetMinutes || 0) });

  await linkIssues(issueKey, review.key).catch(() => false);
  if (req.incidentKey) await linkIssues(issueKey, req.incidentKey).catch(() => false);

  const token = {
    issueKey,
    accountId,
    reason: req.reason,
    incidentKey: req.incidentKey,
    reviewKey: review.key,
    at: now.toISOString(),
    deadline,
    expiresAt: new Date(now.getTime() + TOKEN_HOURS * 3600000).toISOString(),
  };
  await kvs.set(`breakglass:${issueKey}`, token, { ttl: { unit: 'HOURS', value: TOKEN_HOURS } });

  // Permanent log for the audit scorecard (F9).
  const log = (await kvs.get('breakglass-log')) || [];
  log.push({ issueKey, accountId, reason: req.reason, incidentKey: req.incidentKey, reviewKey: review.key, at: token.at, deadline, used: false, reviewedAt: null, escalated: false });
  await kvs.set('breakglass-log', log.slice(-500));

  await addAppComment(issueKey, [
    adf.paragraph(adf.text('🚨 '), adf.bold('VaultGate break-glass activated'), adf.text(' by '), adf.mention(accountId), adf.text(`. They may move this release through approval in the next ${TOKEN_HOURS} hours.`)),
    adf.paragraph(adf.text(`Reason: ${req.reason || '—'}${req.incidentKey ? ` · Incident ${req.incidentKey}` : ''}. Review ticket ${review.key} is due ${deadline}.`)),
  ]);
  return token;
}

/** Update the log entry when the override was actually used for a release. */
export async function markBreakGlassUsed(issueKey, reviewKey, receiptSeq) {
  const log = (await kvs.get('breakglass-log')) || [];
  const entry = [...log].reverse().find((e) => e.issueKey === issueKey && e.reviewKey === reviewKey);
  if (entry) {
    entry.used = true;
    entry.receiptSeq = receiptSeq;
    await kvs.set('breakglass-log', log);
  }
  await kvs.delete(`breakglass:${issueKey}`);
}

export async function getBreakGlassLog() {
  return (await kvs.get('breakglass-log')) || [];
}
