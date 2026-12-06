/**
 * Segregation-of-Duties rules — F1 decision half, plus F6 explanations.
 *
 * This file is deliberately pure: it takes evidence (plain JSON) and returns a
 * decision. No API calls, no AI, no randomness. The same evidence and the same
 * approver ALWAYS give the same answer, which is what auditors need.
 */
import { secondsBetween } from './util.js';

const HOP_NAMES = ['directly', 'one step back', 'two steps back', 'three steps back'];

/**
 * Decide whether `approverId` may approve the release described by `evidence`.
 *
 * @returns {{
 *   allowed: boolean,
 *   violations: Array<{rule, title, detail, hop, ref, refType, url}>,
 *   warnings: Array<{rule, title, detail}>,
 * }}
 */
export function evaluate(evidence, approverId, config, now = new Date()) {
  const violations = [];
  const warnings = [];

  // Rule SOD-1: the approver must not have touched anything in the chain.
  const hits = evidence.involvement.filter((entry) => entry.accountId === approverId);
  for (const hit of hits) {
    violations.push({
      rule: 'SOD-1',
      title: 'Approver was involved in this work',
      detail: `You ${hit.label}.`,
      hop: hit.hop,
      hopName: HOP_NAMES[hit.hop] || `${hit.hop} steps back`,
      ref: hit.ref,
      refType: hit.refType,
      url: hit.url,
      when: hit.when,
    });
  }

  // Warning RS-1: "rubber stamp" — approved suspiciously fast.
  if (evidence.statusEnteredAt && config.rubberStampSeconds > 0) {
    const seconds = secondsBetween(evidence.statusEnteredAt, now.toISOString());
    if (seconds >= 0 && seconds < config.rubberStampSeconds) {
      warnings.push({
        rule: 'RS-1',
        title: 'Very fast approval',
        detail: `Approved ${seconds}s after the ticket reached "${evidence.root.status}". Fast approvals are flagged for review.`,
        seconds,
      });
    }
  }

  // Warning EV-1: parts of the chain could not be read, so they weren't checked.
  for (const text of evidence.warnings || []) {
    warnings.push({ rule: 'EV-1', title: 'Part of the chain could not be checked', detail: text });
  }

  return { allowed: violations.length === 0, violations, warnings };
}

/**
 * Everyone involved, grouped per person — used for the "who touched what" list
 * and to exclude people from the suggested-approver list.
 */
export function involvedPeople(evidence) {
  const people = new Map();
  for (const entry of evidence.involvement) {
    const list = people.get(entry.accountId) || [];
    list.push(entry);
    people.set(entry.accountId, list);
  }
  return [...people.entries()].map(([accountId, entries]) => ({
    accountId,
    entries: entries.sort((a, b) => a.hop - b.hop),
    closestHop: Math.min(...entries.map((e) => e.hop)),
  })).sort((a, b) => a.closestHop - b.closestHop);
}

/**
 * Short plain-English message for Jira's transition error box (validators can
 * only show text, so keep it scannable).
 */
export function blockMessage(decision) {
  const lines = decision.violations.slice(0, 4).map((v) => `• ${v.detail}`);
  const more = decision.violations.length > 4 ? `\n• …and ${decision.violations.length - 4} more.` : '';
  return `VaultGate blocked this approval: the approver can't approve work they were involved in.\n${lines.join('\n')}${more}\nOpen the VaultGate panel on this ticket to find an independent approver.`;
}
