/**
 * Tests for code evidence: signed attestations that CI writes into the Jira
 * ticket, who wrote the code, who reviewed it, and how that feeds the
 * two-person rule.
 *
 * Run with:  npm test
 */
import { test, mock, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createKvs, WhereConditions, createSite, FakeResolver, fakeGraph } from './fakes.js';

const kvs = createKvs();
let fake = createSite();

mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions } });
mock.module('@forge/api', {
  namedExports: {
    asApp: () => fake.api.asApp(),
    asUser: () => fake.api.asUser(),
    route: (...args) => fake.api.route(...args),
  },
});
mock.module('@forge/resolver', { defaultExport: FakeResolver });
mock.module('@forge/teamwork-graph', { namedExports: { graph: fakeGraph } });

let validate;
let onIssueUpdated;
let defs;
let code;
let auditor;
let receiptsLib;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  ({ handler: defs } = await import('../src/resolvers.js'));
  code = await import('../src/lib/change/code.js');
  auditor = await import('../src/lib/record/auditor.js');
  receiptsLib = await import('../src/lib/record/receipts.js');
});

/* ------------------------------ test site ------------------------------ */

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';
const SECRET = 'test-secret-0123456789abcdef';

function issue(key, id, fields) {
  return {
    key,
    id,
    fields: {
      summary: `${key} summary`,
      description: null,
      status: { name: 'Ready for approval', statusCategory: { key: 'indeterminate' } },
      project: { key: key.split('-')[0] },
      issuetype: { name: 'Task' },
      created: T0,
      updated: T0,
      issuelinks: [],
      subtasks: [],
      labels: [],
      ...fields,
    },
  };
}

function seedSite() {
  fake = createSite();
  const s = fake.site;
  // Created by the release manager; the CODE is written by Priya.
  s.issues['PAY-7'] = issue('PAY-7', '30007', { summary: 'Lower retry limit', creator: user('lead'), reporter: user('lead'), assignee: null });
  s.changelogs['PAY-7'] = [];
  s.remoteLinks['PAY-7'] = [];
  s.assignable = ['lead', 'priya', 'rahul', 'meera'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

const IDENTITIES = [
  { accountId: 'priya', ids: ['github:priya-dev'] },
  { accountId: 'rahul', ids: ['github:rahul-k'] },
];
const BASE = {
  quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false,
  requireSecondAdmin: false, requirePromise: false, codeEvidenceMinRisk: 'NEVER', codeIdentities: IDENTITIES,
};

beforeEach(async () => {
  kvs.store.clear();
  kvs.secrets.clear();
  kvs.store.set('config', BASE);
  seedSite();
});

/** A valid attestation body; override any part. */
function attestation(over = {}, prOver = {}) {
  return {
    provider: 'github',
    repository: 'bank/payments',
    issueKeys: ['PAY-7'],
    sentAt: new Date().toISOString(),
    pullRequest: {
      id: '481', title: 'Lower retry limit', url: 'https://git.example/pr/481', state: 'MERGED',
      author: { login: 'priya-dev' }, approvers: [{ login: 'rahul-k' }], mergeSha: '9f2c1e7a4b', ...prOver,
    },
    commits: [{ sha: '3a1b9c0d2e', author: { login: 'priya-dev' } }],
    files: ['src/payments/retry.ts'],
    ...over,
  };
}

/** What CI does: sign the payload and write it into the ticket property. */
function signed(body, secret = SECRET) {
  const payload = JSON.stringify(body);
  return { payload, signature: code.signBody(payload, secret) };
}
function send(body, { secret = SECRET, issueKey = 'PAY-7', entries } = {}) {
  fake.site.properties[`${issueKey}:vaultgate-code`] = { attestations: entries || [signed(body, secret)] };
}

async function approve(key, by) {
  const v = await validate({ issue: { key, id: fake.site.issues[key].id }, user: { accountId: by }, transition: { from: { id: '1' }, to: { id: '2' } } });
  if (!v.result) return v;
  const i = fake.site.issues[key];
  i.fields.status = { name: 'Approved', statusCategory: { key: 'indeterminate' } };
  await onIssueUpdated({
    eventType: 'avi:jira:updated:issue', atlassianId: by, eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status } },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready', toString: 'Approved', to: '2' }] },
  });
  return v;
}

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};

/* ========================= verification security ========================= */

test('Verify: with no secret set, any attestation on the ticket is refused and blocks approval', async () => {
  send(attestation());
  const v = await approve('PAY-7', 'meera');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /No signing secret/);
});

test('Verify: forged, edited, copied and malformed attestations are refused; each one blocks every approver', async () => {
  await kvs.setSecret('code-intake-secret', SECRET);
  const cases = [
    [() => send(attestation(), { secret: 'not-the-secret' }), /Signature does not match/],
    [() => {
      const entry = signed(attestation());
      send(null, { entries: [{ ...entry, payload: entry.payload.replace('rahul-k', 'meera-x') }] });
    }, /Signature does not match/],
    [() => send(null, { entries: [signed(attestation({ issueKeys: ['OTHER-1'] }))] }), /copied from another ticket/],
    [() => { fake.site.properties['PAY-7:vaultgate-code'] = { nope: true }; }, /expected format/],
    [() => send(null, { entries: [{ payload: '{not json', signature: code.signBody('{not json', SECRET) }] }), /not valid JSON/],
  ];
  for (const [arrange, why] of cases) {
    arrange();
    const v = await approve('PAY-7', 'meera');
    assert.equal(v.result, false, String(why));
    assert.match(v.errorMessage, why);
  }
});

test('Verify: a newer attestation for the same pull request replaces the older one', () => {
  const older = signed(attestation({ sentAt: '2026-11-01T00:00:00.000Z' }, { approvers: [] }));
  const newer = signed(attestation({ sentAt: '2026-11-02T00:00:00.000Z' }));
  const { valid, rejected } = code.verifyAttestations({ attestations: [older, newer] }, 'PAY-7', SECRET);
  assert.equal(rejected.length, 0);
  assert.equal(valid.length, 1);
  assert.equal(valid[0].pullRequest.approvers.length, 1);
});

test('Verify: strict validation refuses incomplete facts instead of guessing', () => {
  const bad = [
    [attestation({ provider: 'svn' }), /provider/],
    [attestation({ issueKeys: ['not a key'] }), /issueKeys/],
    [attestation({}, { author: {} }), /author/],
    [attestation({}, { approvers: [{}] }), /approvers/],
    [attestation({}, { state: 'WHATEVER' }), /state/],
    [attestation({}, { mergeSha: null }), /MERGED pull request must include mergeSha/],
    [attestation({ commits: [] }), /commits/],
    [attestation({ commits: [{ sha: 'zz', author: { login: 'x' } }] }), /sha/],
  ];
  for (const [body, why] of bad) {
    const r = code.validateAttestation(body);
    assert.equal(r.ok, false, String(why));
    assert.match(r.error, why);
  }
  assert.equal(code.validateAttestation(attestation()).ok, true);
});

test('Verify: the signature check is exact', () => {
  const body = '{"a":1}';
  assert.equal(code.verifySignature(body, code.signBody(body, SECRET), SECRET), true);
  assert.equal(code.verifySignature(`${body} `, code.signBody(body, SECRET), SECRET), false);
  assert.equal(code.verifySignature(body, 'sha256=00', SECRET), false);
  assert.equal(code.verifySignature(body, code.signBody(body, SECRET).slice(7), SECRET), false);
  assert.equal(code.verifySignature(body, code.signBody(body, SECRET), ''), false);
});

/* ============================ code evidence ============================ */

test('Evidence: PR author and commit authors count as involved; reviewers do not', () => {
  const att = code.validateAttestation(attestation({ commits: [
    { sha: '1111111', author: { login: 'priya-dev' } },
    { sha: '2222222', author: { login: 'priya-dev' } },
  ] })).value;
  const ev = code.codeEvidence([att], IDENTITIES);
  assert.equal(ev.available, true);
  assert.deepEqual(ev.involvement.map((e) => [e.accountId, e.kind]), [['priya', 'code-author'], ['priya', 'code-commit']]);
  assert.match(ev.involvement[1].label, /wrote 2 commits/);
  assert.deepEqual(ev.findings, []);
  assert.equal(ev.prs[0].independentApprovals, 1);
  assert.equal(ev.latestMergeSha, '9f2c1e7a4b');
});

test('Evidence: a PR approved by someone who wrote code in it (CR-1) or by nobody (CR-2) is a finding', () => {
  const selfReviewed = code.validateAttestation(attestation({ commits: [{ sha: '1111111', author: { login: 'rahul-k' } }] })).value;
  assert.equal(code.codeEvidence([selfReviewed], IDENTITIES).findings[0].rule, 'CR-1');

  // Even when NOBODY is mapped, the same login on both sides is caught.
  const unmappedSelf = code.validateAttestation(attestation({}, { author: { login: 'ghost' }, approvers: [{ login: 'ghost' }] })).value;
  const ev = code.codeEvidence([unmappedSelf], []);
  assert.equal(ev.findings[0].rule, 'CR-1');
  assert.ok(ev.unmapped.includes('github:ghost'));

  const unreviewed = code.validateAttestation(attestation({}, { approvers: [] })).value;
  assert.equal(code.codeEvidence([unreviewed], IDENTITIES).findings[0].rule, 'CR-2');
});

test('Requirement: risk level and protected paths decide when code evidence is required', () => {
  assert.equal(code.codeRequired({ level: 'HIGH' }, [], { codeEvidenceMinRisk: 'HIGH' }), true);
  assert.equal(code.codeRequired({ level: 'MEDIUM' }, [], { codeEvidenceMinRisk: 'HIGH' }), false);
  assert.equal(code.codeRequired({ level: 'LOW' }, [{ pattern: 'x' }], { codeEvidenceMinRisk: 'NEVER' }), true);
  assert.equal(code.codeRequired(undefined, [], { codeEvidenceMinRisk: 'HIGH' }), true, 'unknown risk = worst case');
});

/* ============================== end to end ============================== */

test('E2E: the code author cannot approve; an independent person can, and the receipt freezes the PR and merged commit', async () => {
  await kvs.setSecret('code-intake-secret', SECRET);
  send(attestation());

  const byAuthor = await approve('PAY-7', 'priya');
  assert.equal(byAuthor.result, false);
  assert.match(byAuthor.errorMessage, /You opened pull request bank\/payments#481/);

  const ok = await approve('PAY-7', 'meera');
  assert.equal(ok.result, true);
  const [receipt] = await receiptsLib.loadAllReceipts();
  assert.equal(receipt.evidence.code.prs[0].ref, 'bank/payments#481');
  assert.equal(receipt.approvedCommit, '9f2c1e7a4b');
  assert.ok(receipt.evidence.involved.includes('priya'));
});

test('E2E: a PR approved by its own author blocks EVERY release approver (not just the author)', async () => {
  await kvs.setSecret('code-intake-secret', SECRET);
  send(attestation({}, { approvers: [{ login: 'priya-dev' }] }));
  const v = await approve('PAY-7', 'meera');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /code review was not independent/);
});

test('E2E: before code evidence is set up (no secret), a missing attestation is a warning, not a block', async () => {
  kvs.store.set('config', { ...BASE, codeEvidenceMinRisk: 'LOW' });
  const overview = await call('getOverview', { issueKey: 'PAY-7' }, 'meera');
  assert.equal(overview.needsCode, false);
  assert.ok(overview.viewerDecision.warnings.some((w) => /not set up yet/.test(w.detail)));
  assert.equal((await approve('PAY-7', 'meera')).result, true);
});

test('E2E: when code evidence is set up and required, missing evidence and unmapped people both block (fail-closed)', async () => {
  kvs.store.set('config', { ...BASE, codeEvidenceMinRisk: 'LOW' });
  await kvs.setSecret('code-intake-secret', SECRET);
  const none = await approve('PAY-7', 'meera');
  assert.equal(none.result, false);
  assert.match(none.errorMessage, /no signed code attestation/);

  send(attestation({}, { author: { login: 'stranger' }, approvers: [{ login: 'rahul-k' }] }));
  const unmapped = await approve('PAY-7', 'meera');
  assert.equal(unmapped.result, false);
  assert.match(unmapped.errorMessage, /github:stranger/);

  // Mapping the stranger to a real account clears it.
  kvs.store.set('config', { ...BASE, codeEvidenceMinRisk: 'LOW', codeIdentities: [...IDENTITIES, { accountId: 'lead2', ids: ['github:stranger'] }] });
  assert.equal((await approve('PAY-7', 'meera')).result, true);
});

test('E2E: a protected code path in the attestation makes code evidence mandatory and raises the risk', async () => {
  kvs.store.set('config', { ...BASE, protectedPaths: [{ pattern: 'src/payments/crypto/', rule: 'Card encryption', minRisk: 'CRITICAL' }] });
  await kvs.setSecret('code-intake-secret', SECRET);
  send(attestation({ files: ['src/payments/crypto/keys.ts'] }, { author: { login: 'stranger' } }));
  const overview = await call('getOverview', { issueKey: 'PAY-7' }, 'meera');
  assert.equal(overview.risk.level, 'CRITICAL');
  assert.equal(overview.needsCode, true);
  const v = await approve('PAY-7', 'meera');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /github:stranger/);
});

test('Admin: secret rotation is admin-only, the secret is returned once, and rotation invalidates old evidence', async () => {
  await assert.rejects(() => call('codeRotateSecret', {}, 'priya'));
  const first = await call('codeRotateSecret', {}, 'admin');
  assert.match(first.secret, /^[0-9a-f]{64}$/);
  const info = await call('codeIntakeInfo', {}, 'admin');
  assert.equal(info.hasSecret, true);
  assert.equal(info.property, 'vaultgate-code');
  assert.equal(info.rotations[0].by, 'admin');
  assert.equal(JSON.stringify(info).includes(first.secret), false, 'the secret is never shown again');
  // Evidence signed with the first secret works, until the secret is rotated.
  send(attestation(), { secret: first.secret });
  assert.equal((await call('getOverview', { issueKey: 'PAY-7' }, 'meera')).evidence.code.available, true);
  await call('codeRotateSecret', {}, 'admin');
  const after = await call('getOverview', { issueKey: 'PAY-7' }, 'meera');
  assert.equal(after.evidence.code.available, false);
  assert.match(after.evidence.code.rejected[0].reason, /Signature does not match/);
});

test('Auditor: a receipt with a non-independent code review is an EXCEPTION', () => {
  let prev = receiptsLib.GENESIS;
  const r = {
    kind: 'NORMAL', issueKey: 'PAY-7', projectKey: 'PAY', summary: 'x', approverId: 'meera', signoffs: ['meera'],
    approvedAt: '2026-11-25T00:00:00.000Z', evidence: { involved: ['priya'], pages: [], code: { findings: [{ rule: 'CR-1', text: 'PR x was approved by its author.' }] } },
    seq: 1, prevHash: prev, writtenAt: '2026-11-25T00:00:00.000Z',
  };
  r.hash = receiptsLib.computeReceiptHash(r);
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const [answer] = auditor.answerRequests(requests, [r]).answers;
  assert.equal(answer.status, 'EXCEPTION');
  assert.match(answer.receipts[0].failed.join(' '), /Code review not independent/);
});
