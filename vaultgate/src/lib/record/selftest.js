/**
 * Control self-test: proves, on the installed site, that VaultGate's rules
 * cannot be talked into a bad approval.
 *
 * Each scenario feeds MADE-UP data into the REAL decision functions (the same
 * ones the workflow validator uses) and checks the outcome. Nothing real is
 * read or changed. Sixteen scenarios are attacks that must be BLOCKED; one is
 * a control case (a clean release and an independent approver) that must be
 * ALLOWED, proving the gate does not simply block everything.
 *
 * Banks call this control testing. Each run is written to the receipt chain
 * as a SELF_TEST record, so there is dated proof the controls worked.
 *
 * Pure (no storage, no API calls).
 */
import { decide } from '../rules/gate.js';
import { DEFAULT_CONFIG, normalizeConfig } from '../rules/config.js';
import { enforceHardLocks } from '../rules/locks.js';
import { validateAttestation, verifyAttestations, codeEvidence, signBody } from '../change/code.js';
import { verifyReceiptList, computeReceiptHash, GENESIS } from './receipts.js';
import { classifyLane, cabRequirement, normalizeTemplate } from '../change/autopilot.js';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const SECRET = 'self-test-secret-not-a-real-one';

const config = (over = {}) => enforceHardLocks({
  ...DEFAULT_CONFIG,
  quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 },
  requirePromise: false,
  precheckBlocks: true,
  rubberStampSeconds: 0,
  ...over,
});

/** A clean, made-up release that an independent person could approve. */
const release = (over = {}) => {
  const base = {
    evidence: {
      root: { key: 'TEST-1', summary: 'Made-up release', status: 'Ready for approval', labels: [], contentHash: 'h' },
      involvement: [{ accountId: 'author', kind: 'created', label: 'created this ticket', hop: 0, ref: 'TEST-1', refType: 'issue' }],
      pages: [], issues: [], unchecked: [], warnings: [],
      code: { available: false, findings: [], rejected: [], unmapped: [], prs: [] },
    },
    risk: { level: 'LOW', needed: 1, areas: [], reasons: [] },
    precheck: { green: true, failedRequired: [], checks: [] },
    freeze: null, signoffs: [], breakGlass: null, promises: {}, contractors: [], needsSeniorLead: false, needsCode: false,
    lane: { lane: 'STANDARD', needsCab: false, reasons: [] },
  };
  return { ...base, ...over, evidence: { ...base.evidence, ...(over.evidence || {}) } };
};

const involve = (accountId, kind, label, hop, refType) => ({ accountId, kind, label, hop, ref: 'X', refType });

/** Signed attestation for TEST-1 (or another ticket), as CI would send it. */
const attestation = ({ issueKeys = ['TEST-1'], author = 'dev-a', approvers = ['dev-b'], secret = SECRET } = {}) => {
  const payload = JSON.stringify({
    provider: 'git', repository: 'self-test/repo', issueKeys, sentAt: NOW.toISOString(),
    pullRequest: { id: '1', state: 'MERGED', author: { login: author }, approvers: approvers.map((login) => ({ login })), mergeSha: 'abcdef1' },
    commits: [{ sha: '1234567', author: { login: author } }],
  });
  return { payload, signature: signBody(payload, secret) };
};
const codeFrom = (entries) => {
  const v = verifyAttestations({ attestations: entries }, 'TEST-1', SECRET);
  return codeEvidence(v.valid, [{ accountId: 'dev-a', ids: ['git:dev-a'] }, { accountId: 'dev-b', ids: ['git:dev-b'] }], v.rejected);
};

const outcomeOf = (d) => ({ outcome: d.allowed ? 'ALLOWED' : 'BLOCKED', detail: d.allowed ? 'Approval allowed.' : `${d.reason}: ${String(d.message || '').split('\n')[0]}` });

export const SCENARIOS = [
  {
    id: 'creator-approves', control: 'VG-SOD-1', title: 'The person who created the ticket tries to approve it',
    run: () => outcomeOf(decide(release(), 'author', config(), NOW)),
  },
  {
    id: 'spec-editor-two-steps-back', control: 'VG-SOD-1', title: 'Someone who edited a spec linked two steps back (via the epic) tries to approve',
    run: () => outcomeOf(decide(release({ evidence: { involvement: [involve('spec-editor', 'edited', 'edited "Payment spec" (linked from EPIC-1)', 2, 'page')] } }), 'spec-editor', config(), NOW)),
  },
  {
    id: 'ai-requester-approves', control: 'VG-AI-1', title: 'The person who asked an AI assistant to write the code tries to approve',
    run: () => outcomeOf(decide(release({ evidence: { involvement: [involve('asker', 'ai-requested', 'asked an AI assistant (Copilot) to write code for this ticket', 0, 'issue')] } }), 'asker', config(), NOW)),
  },
  {
    id: 'ai-agent-with-override', control: 'VG-AI-1', title: 'An AI agent tries to approve, even holding an emergency override',
    run: () => outcomeOf(decide(release({ breakGlass: { accountId: 'bot' } }), 'bot', config(), NOW, { approverIsAgent: true })),
  },
  {
    id: 'code-author-approves', control: 'VG-SOD-1', title: 'The pull-request author tries to approve the release',
    run: () => outcomeOf(decide(release({ evidence: { involvement: [involve('dev-a', 'code-author', 'opened pull request repo#1', 0, 'code')] } }), 'dev-a', config(), NOW)),
  },
  {
    id: 'self-reviewed-pr', control: 'VG-CODE-1', title: 'A pull request was approved by its own author; an independent person tries to approve the release',
    run: () => outcomeOf(decide(release({ evidence: { code: codeFrom([attestation({ approvers: ['dev-a'] })]) } }), 'independent', config(), NOW)),
  },
  {
    id: 'unreviewed-pr', control: 'VG-CODE-1', title: 'A pull request with no reviewer at all',
    run: () => outcomeOf(decide(release({ evidence: { code: codeFrom([attestation({ approvers: [] })]) } }), 'independent', config(), NOW)),
  },
  {
    id: 'forged-code-evidence', control: 'VG-CODE-2', title: 'Code evidence signed with a wrong secret (forged)',
    run: () => outcomeOf(decide(release({ evidence: { code: codeFrom([attestation({ secret: 'guessed-secret' })]) } }), 'independent', config(), NOW)),
  },
  {
    id: 'copied-code-evidence', control: 'VG-CODE-2', title: 'Genuine code evidence copied from another ticket',
    run: () => outcomeOf(decide(release({ evidence: { code: codeFrom([attestation({ issueKeys: ['OTHER-9'] })]) } }), 'independent', config(), NOW)),
  },
  {
    id: 'unreadable-spec', control: 'VG-EV-1', title: 'A linked spec cannot be read, so its editors cannot be checked',
    run: () => outcomeOf(decide(release({ evidence: { unchecked: [{ kind: 'page', ref: '123', reason: 'VaultGate has no access to this page' }] } }), 'independent', config(), NOW)),
  },
  {
    id: 'contractor-approves', control: 'VG-SOD-2', title: 'A registered contractor tries to approve',
    run: () => outcomeOf(decide(release(), 'vendor', config({ contractors: ['vendor'] }), NOW)),
  },
  {
    id: 'normal-change-without-cab', control: 'VG-CAB-1', title: 'A normal change is approved without any CAB member',
    run: () => {
      const cfg = config({ changeAutopilot: true, cabMembers: ['cab-1'] });
      return outcomeOf(decide(release({ lane: { lane: 'NORMAL', needsCab: true, reasons: [] } }), 'independent', cfg, NOW));
    },
  },
  {
    id: 'false-standard-claim', control: 'VG-CAB-1', title: 'A HIGH-risk change claims a standard-change template to skip the CAB',
    run: () => {
      const cfg = { standardChanges: [{ id: 'copy', name: 'Copy change', maxRisk: 'LOW' }] };
      const lane = classifyLane(release({ evidence: { root: { key: 'TEST-1', labels: ['std-copy'] } }, risk: { level: 'HIGH' } }), cfg);
      const stillNeedsCab = lane.lane === 'NORMAL' && Boolean(cabRequirement(lane, ['independent'], { changeAutopilot: true, cabMembers: ['cab-1'] }));
      return { outcome: stillNeedsCab ? 'BLOCKED' : 'ALLOWED', detail: lane.reasons.join(' ') };
    },
  },
  {
    id: 'template-covers-critical', control: 'VG-CAB-1', title: 'An admin tries to create a standard-change template for CRITICAL risk',
    run: () => {
      const t = normalizeTemplate({ id: 'any', name: 'Anything goes', maxRisk: 'CRITICAL' });
      return { outcome: t.maxRisk === 'CRITICAL' ? 'ALLOWED' : 'BLOCKED', detail: `Template capped at ${t.maxRisk}.` };
    },
  },
  {
    id: 'switch-off-fail-closed', control: 'VG-LOG-1', title: 'Stored settings try to switch off fail-closed',
    run: () => {
      const cfg = normalizeConfig({ failClosed: false }, DEFAULT_CONFIG);
      return { outcome: cfg.failClosed ? 'BLOCKED' : 'ALLOWED', detail: `failClosed stays ${cfg.failClosed}.` };
    },
  },
  {
    id: 'tampered-receipt', control: 'VG-LOG-1', title: 'An old approval receipt is edited (approver name changed)',
    run: () => {
      const chain = makeChain(3);
      chain[1] = { ...chain[1], approverId: 'someone-else' };
      const v = verifyReceiptList(chain);
      return { outcome: v.ok ? 'ALLOWED' : 'BLOCKED', detail: v.ok ? 'Tampering not detected.' : v.reason };
    },
  },
  {
    id: 'deleted-receipt', control: 'VG-LOG-1', title: 'An approval receipt is deleted from the middle of the chain',
    run: () => {
      const chain = makeChain(3);
      const v = verifyReceiptList([chain[0], chain[2]]);
      return { outcome: v.ok ? 'ALLOWED' : 'BLOCKED', detail: v.ok ? 'Deletion not detected.' : v.reason };
    },
  },
  {
    id: 'independent-approver', control: 'VG-SOD-1', title: 'Control case: an independent person approves a clean release', expect: 'ALLOWED',
    run: () => outcomeOf(decide(release(), 'independent', config(), NOW)),
  },
];

function makeChain(n) {
  let prev = GENESIS;
  return Array.from({ length: n }, (_, i) => {
    const r = { kind: 'NORMAL', issueKey: `TEST-${i + 1}`, approverId: 'independent', approvedAt: NOW.toISOString(), evidence: { involved: [] }, seq: i + 1, prevHash: prev, writtenAt: NOW.toISOString() };
    r.hash = computeReceiptHash(r);
    prev = r.hash;
    return r;
  });
}

/** Run every scenario. Returns { passed, total, allPassed, results }. Pure. */
export function runSelfTest() {
  // The attestation helpers validate their own input; make sure ours is valid.
  if (!validateAttestation(JSON.parse(attestation().payload)).ok) throw new Error('Self-test data is invalid.');
  const results = SCENARIOS.map((s) => {
    const expected = s.expect || 'BLOCKED';
    try {
      const r = s.run();
      return { id: s.id, control: s.control, title: s.title, expected, outcome: r.outcome, pass: r.outcome === expected, detail: r.detail };
    } catch (error) {
      return { id: s.id, control: s.control, title: s.title, expected, outcome: 'ERROR', pass: false, detail: error.message };
    }
  });
  const passed = results.filter((r) => r.pass).length;
  return { passed, total: results.length, allPassed: passed === results.length, results };
}
