/**
 * Tests for the hard locks, Change Autopilot and Auditor Autopilot.
 *
 * Pure rules are tested directly; the end-to-end tests run the REAL
 * validator, event handler and resolvers against the in-memory fakes.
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
let ap;
let auditor;
let config;
let receiptsLib;
let decide;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  ({ handler: defs } = await import('../src/resolvers.js'));
  ap = await import('../src/lib/change/autopilot.js');
  auditor = await import('../src/lib/record/auditor.js');
  config = await import('../src/lib/rules/config.js');
  receiptsLib = await import('../src/lib/record/receipts.js');
  ({ decide } = await import('../src/lib/rules/gate.js'));
});

/* ------------------------------ test site ------------------------------ */

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';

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

/** A small, clean release: created by Priya, nothing else linked. */
function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['OPS-1'] = issue('OPS-1', '20001', {
    summary: 'Update dashboard copy',
    creator: user('priya'),
    reporter: user('priya'),
    assignee: null,
  });
  s.changelogs['OPS-1'] = [];
  s.remoteLinks['OPS-1'] = [];
  s.assignable = ['priya', 'rahul', 'meera', 'cab1'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

function statusEvent(key, by, { toId = '2', changelogId = `c-${Math.random()}`, toStatus = 'Approved' } = {}) {
  const i = fake.site.issues[key];
  i.fields.status = { name: toStatus, statusCategory: { key: 'indeterminate' } };
  return {
    eventType: 'avi:jira:updated:issue',
    atlassianId: by,
    eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status, summary: i.fields.summary, project: i.fields.project } },
    changelog: { id: changelogId, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready for approval', toString: toStatus, from: '1', to: toId }] },
  };
}

async function approve(key, by, changelogId) {
  const v = await validate({ issue: { key, id: fake.site.issues[key].id }, user: { accountId: by }, transition: { from: { id: '1' }, to: { id: '2' } } });
  if (!v.result) return v;
  await onIssueUpdated(statusEvent(key, by, { changelogId }));
  return v;
}

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};

// Simple rules so only the Autopilot / locks decide the outcome.
const BASE = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, requirePromise: false };

beforeEach(() => {
  kvs.store.clear();
  kvs.store.set('config', BASE);
  seedSite();
});

/* ============================== hard locks ============================== */

test('Lock: fail-closed cannot be switched off by stored settings or by a settings change', async () => {
  kvs.store.set('config', { ...BASE, failClosed: false });
  assert.equal((await config.getConfig()).failClosed, true);
  const next = config.normalizeConfig({ failClosed: false }, await config.getConfig());
  assert.equal(next.failClosed, true);
});

test('Lock: an AI agent / bot can never approve, even with every other rule passing', () => {
  const a = {
    evidence: { root: { key: 'X-1' }, involvement: [], pages: [], issues: [] },
    risk: { level: 'LOW', needed: 1, areas: [] }, precheck: { green: true, failedRequired: [], checks: [] },
    freeze: null, signoffs: [], breakGlass: { accountId: 'bot-1' }, promises: {}, contractors: [],
    lane: { lane: 'STANDARD', needsCab: false },
  };
  const d = decide(a, 'bot-1', BASE, new Date(), { approverIsAgent: true });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'AGENT');
});

test('Lock: an approval that skipped VaultGate is recorded as a BYPASS in the chain and flagged', async () => {
  // The validator has guarded status "2" at least once.
  await validate({ issue: { key: 'OPS-1', id: '20001' }, user: { accountId: 'priya' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  // Now someone moves the ticket to status 2 WITHOUT passing the validator.
  await onIssueUpdated(statusEvent('OPS-1', 'priya', { changelogId: 'sneaky' }));
  const head = await kvs.get('chain:head');
  const record = await kvs.get(`receipt:${String(head.seq).padStart(10, '0')}`);
  assert.equal(record.kind, 'BYPASS');
  assert.equal(record.issueKey, 'OPS-1');
  assert.equal((await kvs.get('state:OPS-1')).state, 'BYPASSED');
  assert.match(JSON.stringify(fake.site.comments.at(-1).body), /approved WITHOUT the VaultGate check/);
  // It must never count as an approved release.
  assert.equal(receiptsLib.isReleaseReceipt(record), false);
  const overview = await call('getOverview', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(overview.receipt, null);
  assert.equal(overview.bypass.seq, record.seq);
});

test('Lock: a normal approval and a re-delivered event are NOT mistaken for a bypass', async () => {
  await approve('OPS-1', 'rahul', 'once');
  // Jira re-delivers the same event (same changelog id).
  await onIssueUpdated(statusEvent('OPS-1', 'rahul', { changelogId: 'once' }));
  const all = await receiptsLib.loadAllReceipts();
  assert.equal(all.length, 1);
  assert.equal(all[0].kind, 'NORMAL');
  assert.equal((await kvs.get('state:OPS-1')).state, 'CLEARED');
});

test('Lock: the validator snapshot is only cleared after the receipt is written', async () => {
  await validate({ issue: { key: 'OPS-1', id: '20001' }, user: { accountId: 'rahul' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  assert.ok(await kvs.get('pending:20001'));
  await onIssueUpdated(statusEvent('OPS-1', 'rahul'));
  assert.equal(await kvs.get('pending:20001'), undefined);
  assert.equal((await receiptsLib.loadAllReceipts()).length, 1);
});

/* ============================ Change Autopilot ============================ */

const TEMPLATES = [{ id: 'copy', name: 'Copy change', maxRisk: 'LOW' }];
const assessment = (over = {}) => ({
  evidence: { root: { labels: ['std-copy'] } },
  risk: { level: 'LOW' },
  precheck: { green: true, checks: [] },
  contractors: [],
  breakGlass: null,
  ...over,
});

test('Autopilot: templates are capped at MEDIUM risk and bad ids are rejected', () => {
  assert.equal(ap.normalizeTemplate({ id: 'x', name: 'X', maxRisk: 'CRITICAL' }).maxRisk, 'LOW');
  assert.equal(ap.normalizeTemplate({ id: 'x', name: 'X', maxRisk: 'MEDIUM' }).maxRisk, 'MEDIUM');
  assert.equal(ap.normalizeTemplate({ id: 'Bad Id!', name: 'X' }), null);
  assert.equal(ap.normalizeTemplate({ id: 'ok', name: '' }), null);
  // One bad template rejects the whole list (nothing silently dropped).
  const cfg = config.normalizeConfig({ standardChanges: [{ id: 'good', name: 'Good' }, { id: '', name: 'Bad' }] }, { ...config.DEFAULT_CONFIG, standardChanges: TEMPLATES });
  assert.deepEqual(cfg.standardChanges.map((t) => t.id), ['copy']);
});

test('Autopilot: a verified template claim is STANDARD; every failed rule falls back to NORMAL with the reason', () => {
  const cfg = { standardChanges: TEMPLATES };
  assert.equal(ap.classifyLane(assessment(), cfg).lane, 'STANDARD');

  const cases = [
    [{ risk: { level: 'MEDIUM' } }, /above the template limit/],
    [{ precheck: { green: false, checks: [{ ok: false, title: 'Rollback plan' }] } }, /Rollback plan/],
    [{ contractors: ['vendor'] }, /contractor/],
    [{ evidence: { root: { labels: ['std-nope'] } } }, /not an approved standard-change template/],
    [{ evidence: { root: { labels: ['std-copy', 'std-other'] } } }, /exactly one is allowed/],
    [{ evidence: { root: { labels: [] } } }, /No standard-change template claimed/],
    [{ risk: undefined }, /Risk is CRITICAL/], // unknown risk = worst case
  ];
  for (const [over, why] of cases) {
    const lane = ap.classifyLane(assessment(over), cfg);
    assert.equal(lane.lane, 'NORMAL', String(why));
    assert.equal(lane.needsCab, true);
    assert.match(lane.reasons.join(' '), why);
  }
  assert.equal(ap.classifyLane(assessment({ breakGlass: { accountId: 'x' } }), cfg).lane, 'EMERGENCY');
});

test('Autopilot: CAB rule is off unless enabled, fails closed with no CAB members, and is met by a CAB signer', () => {
  const normal = { lane: 'NORMAL', needsCab: true };
  assert.equal(ap.cabRequirement(normal, ['rahul'], { changeAutopilot: false }), null);
  assert.match(ap.cabRequirement(normal, ['rahul'], { changeAutopilot: true, cabMembers: [] }).message, /no CAB members are configured/);
  assert.equal(ap.cabRequirement(normal, ['rahul'], { changeAutopilot: true, cabMembers: ['cab1'] }).reason, 'CAB');
  assert.equal(ap.cabRequirement(normal, ['rahul', 'cab1'], { changeAutopilot: true, cabMembers: ['cab1'] }), null);
  assert.equal(ap.cabRequirement({ lane: 'STANDARD', needsCab: false }, ['rahul'], { changeAutopilot: true, cabMembers: [] }), null);
});

test('Autopilot e2e: a NORMAL change waits for a CAB member; the CAB sign-off completes it and the lane is in the receipt', async () => {
  kvs.store.set('config', { ...BASE, changeAutopilot: true, cabMembers: ['cab1'], standardChanges: TEMPLATES });
  const first = await approve('OPS-1', 'rahul');
  assert.equal(first.result, false);
  assert.match(first.errorMessage, /CAB/);
  // Rahul's independent sign-off was recorded, and CAB waits are not "blocks".
  assert.equal(((await kvs.get('block-log')) || []).length, 0);

  const second = await approve('OPS-1', 'cab1');
  assert.equal(second.result, true);
  const [receipt] = await receiptsLib.loadAllReceipts();
  assert.equal(receipt.lane.lane, 'NORMAL');
  assert.deepEqual(receipt.signoffs.sort(), ['cab1', 'rahul']);
  assert.equal(receipt.createdAt, T0);
});

test('Autopilot e2e: a verified STANDARD change ships with one independent approver and no CAB', async () => {
  kvs.store.set('config', { ...BASE, changeAutopilot: true, cabMembers: ['cab1'], standardChanges: TEMPLATES });
  // Make every readiness check green: linked work, rollback plan, testing.
  fake.site.issues['OPS-2'] = issue('OPS-2', '20002', { creator: user('olga'), reporter: user('olga'), assignee: null });
  fake.site.changelogs['OPS-2'] = [];
  fake.site.remoteLinks['OPS-2'] = [];
  Object.assign(fake.site.issues['OPS-1'].fields, {
    labels: ['std-copy'],
    issuelinks: [{ type: { outward: 'relates to', inward: 'relates to' }, outwardIssue: { key: 'OPS-2' } }],
    description: {
      type: 'doc', version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rollback plan: revert the copy. Tested on staging, QA passed.' }] }],
    },
  });
  const overview = await call('getOverview', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(overview.autopilot.lane.lane, 'STANDARD', overview.autopilot.lane.reasons.join(' '));
  assert.equal(overview.autopilot.templateLabel, 'std-copy');

  // One independent approver, no CAB member, and it goes through.
  const v = await approve('OPS-1', 'rahul');
  assert.equal(v.result, true);
  const [receipt] = await receiptsLib.loadAllReceipts();
  assert.equal(receipt.lane.lane, 'STANDARD');
  assert.equal(receipt.lane.templateId, 'copy');
});

test('Autopilot e2e: the SAME ticket without a rollback plan is NORMAL and needs the CAB', async () => {
  kvs.store.set('config', { ...BASE, changeAutopilot: true, cabMembers: ['cab1'], standardChanges: TEMPLATES });
  fake.site.issues['OPS-1'].fields.labels = ['std-copy'];
  const v = await approve('OPS-1', 'rahul');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /CAB/);
});

test('Autopilot: lead time per lane is the median hours from created to approved', () => {
  const r = (lane, created, approved) => ({ kind: 'NORMAL', lane: lane ? { lane } : null, createdAt: created, approvedAt: approved });
  const stats = ap.leadTimeStats([
    r('STANDARD', '2026-01-01T00:00:00Z', '2026-01-01T02:00:00Z'),
    r('STANDARD', '2026-01-01T00:00:00Z', '2026-01-01T04:00:00Z'),
    r('NORMAL', '2026-01-01T00:00:00Z', '2026-01-08T00:00:00Z'),
    r(null, '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z'),
    { kind: 'BYPASS', createdAt: '2026-01-01T00:00:00Z', approvedAt: '2026-01-01T00:00:01Z' },
  ]);
  assert.equal(stats.STANDARD.medianHours, 3);
  assert.equal(stats.NORMAL.medianDays, 7);
  assert.equal(stats.BEFORE.count, 1);
});

/* =========================== Auditor Autopilot =========================== */

test('Auditor: the CSV is parsed by fixed rules; bad rows are INVALID, never guessed', () => {
  assert.equal(auditor.parseRequests('').ok, false);
  assert.match(auditor.parseRequests('keyword\nloan').error, /"id" column/);
  assert.match(auditor.parseRequests('id,colour\nA,red').error, /Unknown column/);
  const { requests } = auditor.parseRequests([
    'id,keyword,period,tag,project',
    'PBC-1,"loan, calculator",2026-q3,,PAY',
    'PBC-2,,,,',
    'PBC-1,x,,,',
    'PBC-3,,Q3 2026,,',
    'PBC-4,,,,pay team',
    ',loan,,,',
  ].join('\n'));
  assert.equal(requests[0].invalid, null);
  assert.equal(requests[0].keyword, 'loan, calculator');
  assert.equal(requests[0].period, '2026-Q3');
  assert.match(requests[1].invalid, /at least one/);
  assert.match(requests[2].invalid, /Duplicate/);
  assert.match(requests[3].invalid, /2026-Q3/);
  assert.match(requests[4].invalid, /project key/);
  assert.match(requests[5].invalid, /Missing id/);
});

/** Build a valid chain of receipts (as appendReceipt would). */
function chainOf(list) {
  let prev = receiptsLib.GENESIS;
  return list.map((data, i) => {
    const r = { ...data, seq: i + 1, prevHash: prev, writtenAt: '2026-08-01T00:00:00.000Z' };
    r.hash = receiptsLib.computeReceiptHash(r);
    prev = r.hash;
    return r;
  });
}
const rec = (over) => ({
  kind: 'NORMAL', issueKey: 'PAY-1', projectKey: 'PAY', summary: 'Loan calculator rounding',
  approverId: 'rahul', signoffs: ['rahul'], approvedAt: '2026-08-10T10:00:00.000Z',
  evidence: { involved: ['priya'], pages: [] }, ruleTags: ['PCI-DSS 6.4.2'], tags: [], ...over,
});

test('Auditor: OK only with evidence and every control passing; no evidence is a GAP', () => {
  const receipts = chainOf([rec({})]);
  const { requests } = auditor.parseRequests('id,keyword,period,tag\nA,loan calculator,2026-Q3,PCI-DSS 6.4.2\nB,loan calculator,2026-Q1,\nC,nothing here,,');
  const { answers, totals } = auditor.answerRequests(requests, receipts);
  assert.equal(answers[0].status, 'OK');
  assert.deepEqual(answers[0].receipts.map((r) => r.seq), [1]);
  assert.equal(answers[1].status, 'GAP');
  assert.equal(answers[2].status, 'GAP');
  assert.deepEqual(totals, { OK: 1, EXCEPTION: 0, NOT_CHECKED: 0, GAP: 2, INVALID: 0 });
});

test('Auditor: self-approval, bypass, unreviewed override, drift and watch-only are EXCEPTIONS', () => {
  const receipts = chainOf([
    rec({ issueKey: 'PAY-1', approverId: 'priya', signoffs: ['priya'] }),
    rec({ issueKey: 'PAY-2', kind: 'BYPASS', signoffs: [] }),
    rec({ issueKey: 'PAY-3', kind: 'BREAK_GLASS', breakGlass: { reviewKey: 'SEC-1' } }),
    rec({ issueKey: 'PAY-4' }),
    rec({ issueKey: 'PAY-5', watchOnlyBlock: { reason: 'SOD' } }),
  ]);
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const states = { 'PAY-4': { state: 'DRIFT', receiptSeq: 4 } };
  const breakGlassLog = [{ issueKey: 'PAY-3', reviewKey: 'SEC-1', receiptSeq: 3 }];
  const [answer] = auditor.answerRequests(requests, receipts, { states, breakGlassLog }).answers;
  assert.equal(answer.status, 'EXCEPTION');
  const failed = Object.fromEntries(answer.receipts.map((r) => [r.issueKey, r.failed.join(' | ')]));
  assert.match(failed['PAY-1'], /also worked on it/);
  assert.match(failed['PAY-2'], /WITHOUT the VaultGate check/);
  assert.match(failed['PAY-3'], /NOT reviewed/);
  assert.match(failed['PAY-4'], /Changed after approval/);
  assert.match(failed['PAY-5'], /Watch-only/);
});

test('Auditor: a tampered chain turns every affected answer into an EXCEPTION', () => {
  const receipts = chainOf([rec({}), rec({ issueKey: 'PAY-2' })]);
  receipts[0].approverId = 'someone-else'; // edited after it was written
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const result = auditor.answerRequests(requests, receipts);
  assert.equal(result.chain.ok, false);
  assert.equal(result.answers[0].status, 'EXCEPTION');
  assert.ok(result.answers[0].receipts.every((r) => r.failed.some((f) => /chain broken/.test(f))));
});

test('Auditor: the pack carries the whole chain and a fingerprint that changes if anything is edited', () => {
  const receipts = chainOf([rec({})]);
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const result = auditor.answerRequests(requests, receipts);
  const pack = auditor.buildRequestPack('Q3 audit', result, receipts, '2026-12-01T00:00:00.000Z');
  assert.equal(pack.format, 'vaultgate-audit-pack/1');
  assert.equal(pack.receipts.length, 1);
  const again = auditor.buildRequestPack('Q3 audit', result, receipts, '2026-12-01T00:00:00.000Z');
  assert.equal(pack.packFingerprint, again.packFingerprint);
  const edited = auditor.buildRequestPack('Q3 audit (edited)', result, receipts, '2026-12-01T00:00:00.000Z');
  assert.notEqual(pack.packFingerprint, edited.packFingerprint);
});

test('Auditor e2e: admins only, and answers come from the real receipt chain', async () => {
  await approve('OPS-1', 'rahul');
  await assert.rejects(() => call('auditorAnswer', { csv: 'id,project\nA,OPS' }, 'priya'));
  const res = await call('auditorAnswer', { csv: 'id,project\nA,OPS\nB,NOPE' }, 'admin');
  assert.equal(res.ok, true);
  assert.equal(res.answers[0].status, 'OK');
  assert.equal(res.answers[1].status, 'GAP');
  const bad = await call('auditorAnswer', { csv: 'nope' }, 'admin');
  assert.equal(bad.ok, false);
});
