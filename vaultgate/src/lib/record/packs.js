/**
 * F18 — One-click rule packs, and F24 — rule tags on receipts.
 *
 * A pack does NOT add new logic. It only switches on / tightens existing
 * VaultGate settings, the way a bank's compliance team would for that
 * regulation. Applying a pack is a normal settings change, so it still
 * needs a second admin (F17) and is recorded in the receipt chain.
 *
 * Each pack also says which "rule tags" a receipt satisfies, so auditors can
 * filter receipts by the control they are testing (F24).
 *
 * International standards come first. Regional packs (e.g. RBI) are
 * examples of how a bank would add its own regulator's pack, not defaults.
 *
 * Note: the tags are short references to help auditors find evidence. They
 * are not legal advice; each bank maps them to its own control library.
 */

export const PACKS = {
  ISO27001: {
    name: 'ISO/IEC 27001:2022',
    scope: 'international',
    summary: 'Segregation of duties and change management: complete evidence, readiness checks, changes after approval sent back, two-admin settings.',
    rules: [
      'Approval is refused if part of the release cannot be read (no "probably fine").',
      'Readiness checks (linked spec, rollback plan) block approval when missing.',
      'A release changed after approval is sent back for a fresh approval.',
      'VaultGate settings changes need a second Jira admin.',
    ],
    apply: () => ({
      blockOnUnreadable: true,
      precheckBlocks: true,
      reopenOnDrift: true,
      requireSecondAdmin: true,
    }),
    tags: () => ['ISO/IEC 27001:2022 A.5.3 segregation of duties', 'ISO/IEC 27001:2022 A.8.32 change management'],
  },
  'PCI-DSS': {
    name: 'PCI DSS v4.0',
    rules: [
      'MEDIUM and HIGH releases need at least 2 independent approvers; CRITICAL needs 3.',
      'Payments carries more weight in the risk score.',
      'Card-encryption code (src/payments/crypto/) is always CRITICAL.',
    ],
    scope: 'international',
    summary: 'Card / payment code needs 2 independent approvers; card-encryption code is CRITICAL.',
    apply: (c) => ({
      quorum: { ...c.quorum, MEDIUM: Math.max(c.quorum.MEDIUM, 2), HIGH: Math.max(c.quorum.HIGH, 2), CRITICAL: Math.max(c.quorum.CRITICAL, 3) },
      riskAreas: c.riskAreas.map((a) => (a.name === 'Payments' ? { ...a, weight: Math.max(Number(a.weight) || 1, 3) } : a)),
      protectedPaths: c.protectedPaths.some((p) => p.pattern === 'src/payments/crypto/') ? c.protectedPaths
        : [...c.protectedPaths, { pattern: 'src/payments/crypto/', rule: 'Card-encryption code (PCI-DSS 3/6.4)', minRisk: 'CRITICAL' }],
    }),
    // Only releases touching payments are in PCI scope.
    tags: (r) => ((r.risk?.reasons || []).some((x) => /Payments/.test(x)) ? ['PCI-DSS 6.5.1 change control', 'PCI-DSS 6.4 separation of duties'] : []),
  },
  DORA: {
    name: 'EU DORA',
    rules: [
      'Emergency overrides must be reviewed within 24 hours.',
      'Readiness checks block approval when missing.',
      'High-risk approvers sign the Approver Promise.',
    ],
    scope: 'international',
    summary: 'ICT change management with emergency-change review and incident trace-back.',
    apply: (c) => ({
      breakGlassReviewHours: Math.min(c.breakGlassReviewHours, 24),
      precheckBlocks: true,
      requirePromise: true,
    }),
    tags: (r) => ['DORA Art. 9 ICT change management', ...(r.kind === 'BREAK_GLASS' ? ['DORA Art. 9 emergency change'] : [])],
  },
  SOX: {
    name: 'SOX ITGC',
    rules: [
      'Approvals expire after 14 days if not shipped.',
      'VaultGate settings changes need a second Jira admin.',
      'Fail-closed: if the check cannot finish, approval is refused.',
    ],
    scope: 'international',
    summary: 'Change control: approval by someone other than the developer, approvals expire, settings changes need two admins.',
    apply: (c) => ({
      expiryDays: Math.min(c.expiryDays, 14),
      requireSecondAdmin: true,
      failClosed: true,
    }),
    tags: () => ['SOX ITGC change control', 'SOX segregation of duties'],
  },
  RBI: {
    name: 'RBI (India) IT governance',
    rules: [
      'MEDIUM releases need at least 2 independent approvers.',
      'Readiness checks block approval when missing.',
      'Emergency overrides must be reviewed within 24 hours.',
      'No releases on salary day (1st of the month).',
    ],
    scope: 'regional',
    summary: 'Example of a regional pack, to adapt to your own regulator. Two-person rule on all payment and customer-data changes, salary-day freeze, 24h review of emergency changes.',
    apply: (c) => ({
      quorum: { ...c.quorum, MEDIUM: Math.max(c.quorum.MEDIUM, 2) },
      precheckBlocks: true,
      breakGlassReviewHours: Math.min(c.breakGlassReviewHours, 24),
      freezeMonthDays: c.freezeMonthDays.some((w) => /salary/i.test(w.name)) ? c.freezeMonthDays : [...c.freezeMonthDays, { name: 'Salary day', days: [1] }],
    }),
    tags: () => ['RBI IT Governance: change management'],
  },
};

/** Settings after switching a pack on (pure). */
export function applyPack(config, packId) {
  const pack = PACKS[packId];
  if (!pack) throw new Error(`Unknown rule pack ${packId}.`);
  return { ...config, ...pack.apply(config), activePacks: [...new Set([...(config.activePacks || []), packId])] };
}

/** Settings after switching a pack off: only removes it from the list (rules stay as set). */
export function removePack(config, packId) {
  return { ...config, activePacks: (config.activePacks || []).filter((p) => p !== packId) };
}

/** F24: rule tags for a receipt, from the packs active when it was written. */
export function ruleTagsFor(receipt, activePacks) {
  const tags = ['VaultGate SoD-1 two-person rule'];
  for (const id of activePacks || []) tags.push(...(PACKS[id]?.tags(receipt) || []));
  return [...new Set(tags)];
}

/** Pack list for the admin page. */
export function listPacks(activePacks = []) {
  return Object.entries(PACKS).map(([id, p]) => ({ id, name: p.name, summary: p.summary, rules: p.rules || [], scope: p.scope || 'international', active: activePacks.includes(id) }));
}
