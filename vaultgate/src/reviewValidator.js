/**
 * F7 — "VaultGate: independent reviewer" workflow validator.
 *
 * Put it on the transition to Done. It only acts on the break-glass review
 * tickets VaultGate creates: the person who used the emergency override, or
 * who approved the emergency release, may not close its review. Every other
 * ticket passes untouched.
 */
import { getBreakGlassLog } from './lib/change/breakglass.js';
import { getReceiptsForIssue } from './lib/record/receipts.js';

export async function reviewersFor(entry) {
  const blocked = new Set([entry.accountId].filter(Boolean));
  const receipts = await getReceiptsForIssue(entry.issueKey);
  for (const r of receipts) {
    if (r.kind !== 'BREAK_GLASS') continue;
    if (entry.receiptSeq && r.seq !== entry.receiptSeq) continue;
    if (r.approverId) blocked.add(r.approverId);
    for (const id of r.signoffs || []) blocked.add(id);
  }
  return blocked;
}

export async function validateReview(args) {
  const issueKey = args.issue?.key;
  const userId = args.user?.accountId;
  try {
    const entry = (await getBreakGlassLog()).find((e) => e.reviewKey === issueKey);
    if (!entry) return { result: true };
    if (!userId) return { result: false, errorMessage: 'VaultGate could not identify who is closing this review.' };
    const blocked = await reviewersFor(entry);
    if (blocked.has(userId)) {
      return {
        result: false,
        errorMessage: `VaultGate: you used or approved the emergency override on ${entry.issueKey}, so you cannot review it. Next: ask an independent person to review ${entry.issueKey} and move ${issueKey} to Done.`,
      };
    }
    return { result: true };
  } catch (error) {
    console.error(`VaultGate: review check failed for ${issueKey}: ${error.message}`);
    return { result: false, errorMessage: 'VaultGate could not finish its check, so closing this review was paused (fail-closed). Please try again in a moment.' };
  }
}
