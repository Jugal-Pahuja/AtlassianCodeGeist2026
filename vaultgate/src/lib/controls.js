/**
 * VaultGate control catalogue.
 *
 * Every check VaultGate performs has a stable control ID, a plain name, and
 * the international frameworks it helps a bank evidence. Auditors work in
 * control IDs, so showing them makes each block, pass and audit answer
 * traceable to the control being tested.
 *
 * The framework references are GUIDANCE to help auditors find evidence.
 * They are not legal advice; each bank maps them to its own control library.
 *
 * Pure data, no imports: used by the issue panel, decisions and audit answers.
 */

export const FRAMEWORK_NOTE = 'Framework references are guidance to help locate evidence, not legal advice. Map them to your own control library.';

export const CONTROLS = {
  'VG-SOD-1': {
    name: 'Independent approver',
    what: 'Nobody who created, edited or owns any part of the release (ticket, linked tickets, linked specs, code) may approve it.',
    refs: ['ISO/IEC 27001:2022 A.5.3 Segregation of duties', 'ISO/IEC 27001:2022 A.8.32 Change management', 'PCI DSS v4.0 Req. 6.5.1 (approval of changes)', 'DORA Art. 9(4)(e) ICT change management', 'SOX ITGC: program change management'],
  },
  'VG-SOD-2': {
    name: 'Contractors cannot approve',
    what: 'Registered contractors and vendors can never approve a release.',
    refs: ['ISO/IEC 27001:2022 A.5.3 Segregation of duties'],
  },
  'VG-CODE-1': {
    name: 'Independent code review',
    what: 'Every pull request is approved by someone who did not write code in it, and never by nobody.',
    refs: ['PCI DSS v4.0 Req. 6.2.3.1 (code reviewed by someone other than the author)', 'ISO/IEC 27001:2022 A.8.28 Secure coding'],
  },
  'VG-CODE-2': {
    name: 'Verified code evidence',
    what: 'Code authorship comes only from signed attestations; forged, edited or copied evidence blocks approval.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management'],
  },
  'VG-EV-1': {
    name: 'Complete evidence',
    what: 'If part of the release cannot be read, independence cannot be proven, so the approval is not accepted (configurable).',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management'],
  },
  'VG-READY-1': {
    name: 'Change readiness',
    what: 'Linked spec or ticket, rollback plan and, for high risk, a security review before approval.',
    refs: ['PCI DSS v4.0 Req. 6.5.1 (testing and back-out procedures)', 'ISO/IEC 27001:2022 A.8.32 Change management'],
  },
  'VG-QUORUM-1': {
    name: 'Enough independent sign-offs for the risk',
    what: 'Higher-risk releases need more independent approvers, from the right groups.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management', 'DORA Art. 9(4)(e) ICT change management'],
  },
  'VG-CAB-1': {
    name: 'Change advisory approval for normal changes',
    what: 'Normal changes need a Change Advisory Board member; verified standard changes do not.',
    refs: ['ITIL 4 change enablement (standard / normal / emergency changes)'],
  },
  'VG-FREEZE-1': {
    name: 'Change freeze',
    what: 'No releases during freeze windows; emergencies use the override.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management'],
  },
  'VG-AI-1': {
    name: 'AI agents never approve',
    what: 'AI agents and bots can never approve; the person who asked an AI to write code counts as its author.',
    refs: ['ISO/IEC 27001:2022 A.5.3 Segregation of duties'],
  },
  'VG-DRIFT-1': {
    name: 'No change after approval',
    what: 'If the ticket or a linked spec changes after approval, the approval no longer counts.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management', 'PCI DSS v4.0 Req. 6.5.1 (approval of changes)'],
  },
  'VG-LOG-1': {
    name: 'Tamper-evident approval record',
    what: 'Every approval writes a receipt chained to the one before; any change is detected.',
    refs: ['PCI DSS v4.0 Req. 10.3.2 (audit logs protected from modification)', 'ISO/IEC 27001:2022 A.8.15 Logging'],
  },
  'VG-LOG-2': {
    name: 'No approval outside the control',
    what: 'A ticket that reaches an approval status without the VaultGate check is recorded and flagged.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management'],
  },
  'VG-EMERG-1': {
    name: 'Emergency changes reviewed',
    what: 'Emergency overrides need a reason, create a review ticket and must be reviewed by someone else.',
    refs: ['ISO/IEC 27001:2022 A.8.32 Change management', 'ITIL 4 change enablement (emergency changes)'],
  },
  'VG-REVIEW-1': {
    name: 'Review evidence',
    what: 'What each approver reviewed in the Review room is recorded with the approval.',
    refs: [],
  },
};

// Which control each decision reason or rule id belongs to.
const BY_REASON = {
  SOD: 'VG-SOD-1', 'SOD-1': 'VG-SOD-1', 'CG-1': 'VG-SOD-2',
  CODE: 'VG-CODE-1', 'CR-1': 'VG-CODE-1', 'CR-2': 'VG-CODE-1',
  UNCHECKED: 'VG-EV-1', 'EV-1': 'VG-EV-1',
  PRECHECK: 'VG-READY-1', QUORUM: 'VG-QUORUM-1', PROMISE: 'VG-QUORUM-1',
  CAB: 'VG-CAB-1', FREEZE: 'VG-FREEZE-1', AGENT: 'VG-AI-1',
  DRIFT: 'VG-DRIFT-1', BYPASS: 'VG-LOG-2', BREAK_GLASS: 'VG-EMERG-1', REVIEW: 'VG-REVIEW-1',
};

/** Control id for a decision reason or rule id ("SOD", "CR-1", ...). */
export function controlIdFor(reasonOrRule) {
  return BY_REASON[reasonOrRule] || null;
}

/** { id, name, what, refs } for a reason/rule, or null. */
export function controlFor(reasonOrRule) {
  const id = controlIdFor(reasonOrRule) || (CONTROLS[reasonOrRule] ? reasonOrRule : null);
  return id ? { id, ...CONTROLS[id] } : null;
}
