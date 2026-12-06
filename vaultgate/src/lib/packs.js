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
 * Note: the tags are short references to help auditors find evidence. They
 * are not legal advice; each bank maps them to its own control library.
 */

export const PACKS = {
  RBI: {
    name: 'RBI (India) IT governance',
    summary: 'Two-person rule on all payment and customer-data changes, salary-day freeze, 24h review of emergency changes.',
    apply: (c) => ({
      quorum: { ...c.quorum, MEDIUM: Math.max(c.quorum.MEDIUM, 2) },
      precheckBlocks: true,
      breakGlassReviewHours: Math.min(c.breakGlassReviewHours, 24),
      freezeMonthDays: c.freezeMonthDays.some((w) => /salary/i.test(w.name)) ? c.freezeMonthDays : [...c.freezeMonthDays, { name: 'Salary day', days: [1] }],
    }),
    tags: () => ['RBI IT Governance: change management'],
  },
  'PCI-DSS': {
    name: 'PCI-DSS v4',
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
    summary: 'Change control: approval by someone other than the developer, approvals expire, settings changes need two admins.',
    apply: (c) => ({
      expiryDays: Math.min(c.expiryDays, 14),
      requireSecondAdmin: true,
      failClosed: true,
    }),
    tags: () => ['SOX ITGC change control', 'SOX segregation of duties'],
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
  return Object.entries(PACKS).map(([id, p]) => ({ id, name: p.name, summary: p.summary, active: activePacks.includes(id) }));
}
