/**
 * Change Autopilot — replaces the weekly CAB meeting for low-risk changes.
 *
 * Banks hold a weekly Change Advisory Board (CAB) where a committee reviews
 * every release, so even a one-line fix can wait a week. VaultGate already
 * knows each release's risk, readiness and who is independent, so it sorts
 * every release into a LANE with fixed rules (no AI):
 *
 *   STANDARD   The ticket claims an admin-approved "standard change" template
 *              (label `std-<id>`) AND VaultGate verifies the claim:
 *              risk within the template's limit, every readiness check green,
 *              no contractor involved. Needs the normal independent
 *              approver(s) but NO CAB. Ships the same day.
 *   NORMAL     Everything else. Needs the normal independent approver(s)
 *              AND at least one CAB member among them. Listed on the
 *              auto-generated CAB agenda.
 *   EMERGENCY  An emergency override (F7 break-glass) is active.
 *
 * What the Autopilot never does: let anything ship without an independent
 * human. It removes the MEETING, not the approval.
 *
 * Strictness:
 *   - A template can never cover HIGH or CRITICAL risk (capped at MEDIUM).
 *   - A claimed template that does not exist, or whose rules fail, falls
 *     back to NORMAL with the exact reason shown. Nothing is guessed.
 *   - If the Autopilot is on and no CAB members are configured, NORMAL
 *     releases cannot complete (fail-closed), rather than slipping through.
 *
 * Everything here is PURE (no API calls, no clock unless passed in).
 */
import { LEVELS } from '../rules/policy.js';

/** Highest risk a standard-change template may ever cover. */
export const MAX_TEMPLATE_RISK = 'MEDIUM';

/** Label a ticket uses to claim a template, e.g. "std-config". */
export const templateLabel = (id) => `std-${id}`;

const rank = (level) => LEVELS.indexOf(level);

/** Validate one template from settings. Returns a clean copy or null. Pure. */
export function normalizeTemplate(t) {
  if (!t || typeof t !== 'object') return null;
  const id = String(t.id || '').trim().toLowerCase();
  const name = String(t.name || '').trim();
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id) || !name) return null;
  const wanted = String(t.maxRisk || 'LOW').toUpperCase();
  // Never above MEDIUM, whatever was typed.
  const maxRisk = rank(wanted) >= 0 && rank(wanted) <= rank(MAX_TEMPLATE_RISK) ? wanted : 'LOW';
  return { id, name, maxRisk, description: String(t.description || '').trim().slice(0, 200) };
}

/**
 * Sort a release into a lane. `a` is the assessment from gate.assess().
 * Returns { lane, template, claimed, reasons[], needsCab }.
 */
export function classifyLane(a, config) {
  const labels = (a.evidence?.root?.labels || []).map((l) => String(l).toLowerCase());
  const templates = (config.standardChanges || []).map(normalizeTemplate).filter(Boolean);
  const claimedIds = labels.filter((l) => l.startsWith('std-')).map((l) => l.slice(4));

  if (a.breakGlass) {
    return { lane: 'EMERGENCY', template: null, claimed: claimedIds, reasons: ['An emergency override is active.'], needsCab: false };
  }

  const reasons = [];
  if (claimedIds.length > 1) {
    reasons.push(`The ticket claims ${claimedIds.length} standard-change templates; exactly one is allowed.`);
  }
  const template = claimedIds.length === 1 ? templates.find((t) => t.id === claimedIds[0]) || null : null;
  if (claimedIds.length === 1 && !template) {
    reasons.push(`"${templateLabel(claimedIds[0])}" is not an approved standard-change template.`);
  }

  if (template) {
    const level = a.risk?.level || 'CRITICAL'; // unknown risk = treat as the worst
    if (rank(level) > rank(template.maxRisk)) {
      reasons.push(`Risk is ${level}, above the template limit of ${template.maxRisk}.`);
    }
    if (!a.precheck?.green) {
      const open = (a.precheck?.checks || []).filter((c) => !c.ok).map((c) => c.title);
      reasons.push(`Not every readiness check is green${open.length ? ` (${open.join(', ')})` : ''}.`);
    }
    if ((a.contractors || []).length) {
      reasons.push('A contractor worked on this release.');
    }
    if (!reasons.length) {
      return {
        lane: 'STANDARD',
        template,
        claimed: claimedIds,
        reasons: [`Matches the approved standard change "${template.name}" and every rule passed.`],
        needsCab: false,
      };
    }
  }

  if (!claimedIds.length) reasons.push('No standard-change template claimed.');
  return { lane: 'NORMAL', template: null, claimed: claimedIds, reasons, needsCab: true };
}

/**
 * The CAB rule, applied after the normal quorum is complete.
 * `signers` = everyone who has signed off, including the current approver.
 * Returns null when satisfied, otherwise { reason, message }.
 */
export function cabRequirement(lane, signers, config) {
  if (!config.changeAutopilot || !lane?.needsCab) return null;
  const cab = config.cabMembers || [];
  if (!cab.length) {
    return {
      reason: 'CAB',
      message: 'VaultGate: this is a NORMAL change and needs a Change Advisory Board (CAB) member to sign off, but no CAB members are configured. Ask a Jira admin to add CAB members in VaultGate settings.',
    };
  }
  if (!signers.some((id) => cab.includes(id))) {
    return {
      reason: 'CAB',
      message: 'VaultGate: this is a NORMAL change, so a Change Advisory Board (CAB) member must be one of the approvers. Your sign-off is recorded; it is on the CAB agenda.',
    };
  }
  return null;
}

/* ------------------------------- metrics ------------------------------- */

const hoursBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 3600000;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);

/**
 * Lead time per lane, from the receipts: ticket created -> approved.
 * Receipts written before the Autopilot existed have no lane and are
 * reported as "before Autopilot", so the comparison is honest. Pure.
 */
export function leadTimeStats(receipts) {
  const groups = { STANDARD: [], NORMAL: [], EMERGENCY: [], BEFORE: [] };
  for (const r of receipts) {
    if (r.kind === 'CONFIG_CHANGE' || r.kind === 'BYPASS' || r.kind === 'SELF_TEST' || r.kind === 'REDACTION') continue;
    if (!r.createdAt || !r.approvedAt) continue;
    const h = hoursBetween(r.createdAt, r.approvedAt);
    if (!Number.isFinite(h) || h < 0) continue;
    const key = r.lane?.lane || 'BEFORE';
    (groups[key] || groups.BEFORE).push(h);
  }
  return Object.fromEntries(Object.entries(groups).map(([k, xs]) => [k, {
    count: xs.length,
    medianHours: round1(median(xs)),
    medianDays: round1(median(xs) === null ? null : median(xs) / 24),
  }]));
}

/* ------------------------------ CAB agenda ------------------------------ */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Confluence storage-format body for the CAB agenda page. Pure.
 * `items` = [{ issueKey, summary, risk, lane, reasons, readiness, signoffs, needed, cabSigned }]
 */
export function cabAgendaBody(items, generatedAt) {
  const normal = items.filter((i) => i.lane === 'NORMAL');
  const standard = items.filter((i) => i.lane === 'STANDARD');
  const row = (i) => `<tr><td>${esc(i.issueKey)}</td><td>${esc(i.summary)}</td><td>${esc(i.risk)}</td>`
    + `<td>${esc(i.readiness)}</td><td>${esc(`${i.signoffs} of ${i.needed}`)}${i.cabSigned ? ' (CAB signed)' : ''}</td>`
    + `<td>${esc((i.reasons || []).join(' '))}</td></tr>`;
  const table = (list) => (list.length
    ? `<table><tbody><tr><th>Ticket</th><th>Summary</th><th>Risk</th><th>Readiness</th><th>Sign-offs</th><th>Why this lane</th></tr>${list.map(row).join('')}</tbody></table>`
    : '<p>None.</p>');
  return [
    `<p><strong>Generated by VaultGate on ${esc(generatedAt)}.</strong> Lanes are decided by fixed rules, not AI. Every release still needs an independent human approver.</p>`,
    `<h2>For CAB review (${normal.length})</h2>`,
    '<p>Normal changes: a CAB member must be one of the approvers.</p>',
    table(normal),
    `<h2>Standard changes, no CAB needed (${standard.length})</h2>`,
    '<p>Verified against an approved standard-change template. Listed for visibility only.</p>',
    table(standard),
  ].join('');
}
