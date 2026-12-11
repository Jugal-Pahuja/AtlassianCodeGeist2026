/**
 * Part B policy rules — all PURE functions (no API calls, no AI, no clock
 * unless passed in), so the same inputs always give the same answer and every
 * rule can be unit tested.
 *
 *   F10 runPrecheck      "is anything missing before you ask for approval?"
 *   F12 scoreRisk        Low / Medium / High / Critical + how many sign-offs
 *   F13 activeFreeze     are we inside a no-release window right now?
 *   F7  breakGlassAllowed is an emergency override allowed at this time?
 *   F14 contractor rules  contractors can't approve; contractor work on
 *                         sensitive areas needs a senior full-time lead
 *       quorumStatus      have enough of the RIGHT independent people signed?
 */

export const LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** Every changed file we know of: AI-written changes + signed code attestations. */
export function changedFiles(evidence) {
  return [...(evidence.aiChanges || []).flatMap((c) => c.files || []), ...(evidence.codeFiles || [])];
}

/** Lower-case text used for keyword matching (ticket text + labels + components + AI-changed files). */
function searchableText(evidence) {
  const root = evidence.root || {};
  const files = changedFiles(evidence);
  return [root.text, ...(root.labels || []), ...(root.components || []), ...files]
    .filter(Boolean).join('\n').toLowerCase();
}

/** Which banking areas (payments, ledger...) does this release touch? */
export function matchRiskAreas(evidence, config) {
  const text = searchableText(evidence);
  return (config.riskAreas || [])
    .map((area) => ({ ...area, hits: area.keywords.filter((k) => text.includes(String(k).toLowerCase())) }))
    .filter((area) => area.hits.length > 0);
}

/** Protected code paths (F8) touched by files an AI assistant changed. */
export function matchProtectedPaths(files, config) {
  return (config.protectedPaths || []).filter((p) => (files || []).some((f) => String(f).includes(p.pattern)));
}

/**
 * F12 — risk score.
 * @param incidents  { [areaName]: number } past incidents per area (from JSM), may be {}
 * @param contractorInvolved  boolean
 */
export function scoreRisk(evidence, config, incidents = {}, contractorInvolved = false) {
  const areas = matchRiskAreas(evidence, config);
  const reasons = [];
  let score = 0;
  for (const area of areas) {
    score += Number(area.weight) || 1;
    reasons.push(`Touches ${area.name} (${area.hits.slice(0, 3).join(', ')})`);
    const count = incidents[area.name] || 0;
    if (count > 0) {
      score += Math.min(count, 3);
      reasons.push(`${area.name} caused ${count} incident(s) in the last ${config.incidentLookbackDays} days`);
    }
  }
  if (contractorInvolved && areas.length) {
    score += 1;
    reasons.push('A contractor worked on a sensitive area');
  }
  let level = score === 0 ? 'LOW' : score <= 2 ? 'MEDIUM' : score <= 4 ? 'HIGH' : 'CRITICAL';

  // A protected path can force a minimum level (e.g. card encryption = CRITICAL).
  const files = changedFiles(evidence);
  for (const p of matchProtectedPaths(files, config)) {
    if (LEVELS.indexOf(p.minRisk) > LEVELS.indexOf(level)) {
      level = p.minRisk;
      reasons.push(`Changes protected code ${p.pattern}`);
    }
  }
  if (!reasons.length) reasons.push('No sensitive banking area detected');
  return {
    level,
    score,
    reasons,
    areas: areas.map((a) => a.name),
    needed: config.quorum?.[level] || 1,
  };
}

/**
 * F10 — pre-check. Fixed rules only. Each check has `required` (blocks
 * approval when precheckBlocks is on) and a plain-English `fix`.
 */
export function runPrecheck(evidence, risk) {
  const root = evidence.root || {};
  const text = (root.text || '').toLowerCase();
  const labels = (root.labels || []).map((l) => l.toLowerCase());
  const highRisk = ['HIGH', 'CRITICAL'].includes(risk?.level);
  const checks = [
    {
      id: 'linked-work',
      title: 'Linked ticket or spec',
      ok: (root.linkCount || 0) > 0 || (evidence.pages || []).length > 0 || evidence.issues.length > 1,
      required: true,
      fix: 'Link the story/epic or the Confluence spec this release implements.',
    },
    {
      id: 'rollback',
      title: 'Rollback plan',
      ok: /roll ?back|revert plan|back-?out/.test(text),
      required: true,
      fix: 'Add a "Rollback plan" section to the description (how to undo this release).',
    },
    {
      id: 'testing',
      title: 'Testing evidence',
      ok: /test(ed|ing| plan| results)|qa /.test(text),
      required: false,
      fix: 'Mention how this was tested (test plan, results or QA sign-off).',
    },
    {
      id: 'blockers',
      title: 'No open blocking tickets',
      ok: !(root.openBlockers || []).length,
      required: false,
      fix: `Finish or unlink the tickets that block this one${(root.openBlockers || []).length ? ` (${root.openBlockers.slice(0, 5).join(', ')})` : ''}.`,
    },
    {
      id: 'spec-tasks',
      title: 'Spec checklist complete',
      ok: !(evidence.pages || []).some((p) => p.ok && p.openTasks > 0),
      required: false,
      fix: `Tick or remove the open checklist items in the linked spec${(evidence.pages || []).filter((p) => p.ok && p.openTasks > 0).map((p) => ` "${p.title}" (${p.openTasks} open)`).join(',')}.`,
    },
    {
      id: 'security',
      title: 'Security sign-off',
      ok: !highRisk || labels.includes('security-reviewed') || /security (review|sign-?off)/.test(text),
      required: highRisk,
      fix: 'High-risk release: add the "security-reviewed" label or a "Security review" note.',
    },
  ];
  const failedRequired = checks.filter((c) => c.required && !c.ok);
  return {
    checks,
    green: checks.every((c) => c.ok),
    failedRequired,
    summary: failedRequired.length
      ? `Missing before approval: ${failedRequired.map((c) => c.title).join(', ')}.`
      : 'Everything an approver needs is here.',
  };
}

/** Local time in the bank's timezone, as { day (0=Sun), hour, date }. */
function localParts(now, offsetMinutes) {
  const local = new Date(now.getTime() + offsetMinutes * 60000);
  return { day: local.getUTCDay(), hour: local.getUTCHours(), date: local.getUTCDate() };
}

/** F13 — returns the freeze window in force at `now`, or null. */
export function activeFreeze(config, now = new Date()) {
  for (const w of config.freezeWindows || []) {
    if (now >= new Date(w.start) && now < new Date(w.end)) {
      return { name: w.name || 'Release freeze', until: w.end };
    }
  }
  const { date } = localParts(now, config.utcOffsetMinutes || 0);
  for (const w of config.freezeMonthDays || []) {
    if ((w.days || []).map(Number).includes(date)) {
      return { name: w.name || 'Monthly freeze', until: null };
    }
  }
  return null;
}

/** True outside Mon–Fri business hours in the bank's timezone. */
export function isOutOfHours(config, now = new Date()) {
  const { day, hour } = localParts(now, config.utcOffsetMinutes || 0);
  const { start, end } = config.businessHours || { start: 9, end: 18 };
  return day === 0 || day === 6 || hour < start || hour >= end;
}

/** F7 — may break-glass be used right now by this person? */
export function breakGlassAllowed(config, accountId, now = new Date()) {
  if (!config.breakGlassEnabled) return { ok: false, reason: 'Break-glass is turned off by your admin.' };
  if ((config.contractors || []).includes(accountId)) return { ok: false, reason: 'Contractors cannot use break-glass.' };
  if (config.breakGlassOutOfHoursOnly && !isOutOfHours(config, now)) {
    return { ok: false, reason: 'Break-glass is only allowed outside business hours. During the day, find an independent approver.' };
  }
  return { ok: true };
}

/** Is a break-glass request well-formed? (reason of 20+ chars OR an incident key) */
export function validateBreakGlassRequest({ reason, incidentKey }) {
  const cleanReason = String(reason || '').trim();
  const cleanIncident = String(incidentKey || '').trim().toUpperCase();
  if (cleanIncident && !/^[A-Z][A-Z0-9_]+-\d+$/.test(cleanIncident)) {
    return { ok: false, reason: 'Incident must be a Jira key like INC-42.' };
  }
  if (!cleanIncident && cleanReason.length < 20) {
    return { ok: false, reason: 'Type a reason of at least 20 characters, or link the incident ticket.' };
  }
  return { ok: true, reason: cleanReason, incidentKey: cleanIncident || null };
}

/** F14 — contractors who worked on this release. */
export function contractorsInvolved(evidence, config) {
  const set = new Set(config.contractors || []);
  return [...new Set(evidence.involvement.filter((i) => set.has(i.accountId)).map((i) => i.accountId))];
}

/**
 * Have enough of the right independent people signed off?
 * @param signoffs [{ accountId, at }] — already SoD-checked approvers
 */
export function quorumStatus(signoffs, risk, config, needsSeniorLead) {
  const people = [...new Set(signoffs.map((s) => s.accountId))];
  const missing = [];
  if (people.length < risk.needed) {
    missing.push(`${risk.needed - people.length} more independent approver(s) (risk ${risk.level} needs ${risk.needed})`);
  }
  if (risk.level === 'CRITICAL') {
    if ((config.securityApprovers || []).length && !people.some((p) => config.securityApprovers.includes(p))) {
      missing.push('one sign-off from Security');
    }
    if ((config.complianceApprovers || []).length && !people.some((p) => config.complianceApprovers.includes(p))) {
      missing.push('one sign-off from Compliance');
    }
  }
  if (needsSeniorLead && !people.some((p) => (config.seniorLeads || []).includes(p))) {
    missing.push('one senior full-time lead (a contractor worked on sensitive code)');
  }
  return { complete: missing.length === 0, people, missing };
}
