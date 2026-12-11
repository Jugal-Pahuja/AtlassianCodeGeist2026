/**
 * Tests for the control self-test: every attack scenario must come out
 * BLOCKED (and the control case ALLOWED), and running it records a dated
 * SELF_TEST record that is never counted as a release approval.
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

let selftest;
let defs;
let receiptsLib;
let setup;

before(async () => {
  selftest = await import('../src/lib/record/selftest.js');
  ({ handler: defs } = await import('../src/resolvers.js'));
  receiptsLib = await import('../src/lib/record/receipts.js');
  setup = await import('../src/lib/reports/setup.js');
});

beforeEach(() => {
  kvs.store.clear();
  fake = createSite();
  fake.site.admins.add('admin');
});

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId } });
};

test('Self-test: every attack is BLOCKED and the control case is ALLOWED', () => {
  const r = selftest.runSelfTest();
  const failed = r.results.filter((x) => !x.pass).map((x) => `${x.id}: expected ${x.expected}, got ${x.outcome} (${x.detail})`);
  assert.deepEqual(failed, []);
  assert.equal(r.allPassed, true);
  assert.equal(r.total, selftest.SCENARIOS.length);
  assert.ok(r.total >= 17);
  const control = r.results.find((x) => x.id === 'independent-approver');
  assert.equal(control.outcome, 'ALLOWED', 'the gate does not simply block everything');
  // Every scenario names the control it tests.
  assert.ok(r.results.every((x) => /^VG-/.test(x.control)));
});

test('Self-test e2e: admin only; the run is a SELF_TEST record that is never a release approval', async () => {
  await assert.rejects(() => call('runSelfTest', {}, 'someone'));
  const res = await call('runSelfTest', {}, 'admin');
  assert.equal(res.allPassed, true);
  const [record] = await receiptsLib.loadAllReceipts();
  assert.equal(record.kind, 'SELF_TEST');
  assert.equal(record.seq, res.receipt);
  assert.equal(receiptsLib.isReleaseReceipt(record), false);
  assert.equal((await receiptsLib.verifyChain()).ok, true);
  const admin = await call('getAdmin', {}, 'admin');
  assert.equal(admin.lastSelfTest.passed, res.total);
  assert.equal(admin.home.tiles.find((t) => t.id === 'approvals').value, '0', 'not counted as an approval');
  assert.ok(!admin.home.recent.some((x) => x.issueKey === 'VAULTGATE-SELFTEST'));
});

test('Receipts: a number already taken is skipped and the head catches up (race-safe)', async () => {
  const first = await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'A-1', approverId: 'x', approvedAt: '2026-01-01T00:00:00Z', evidence: { pages: [], issues: [], involved: [] } });
  // Another approval wrote receipt #2 but its head update has not landed yet.
  const second = { kind: 'NORMAL', issueKey: 'B-1', approverId: 'y', approvedAt: '2026-01-01T00:00:01Z', evidence: { pages: [], issues: [], involved: [] }, seq: 2, prevHash: first.hash, writtenAt: '2026-01-01T00:00:01Z' };
  second.hash = receiptsLib.computeReceiptHash(second);
  await kvs.set('receipt:0000000002', second);
  const third = await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'C-1', approverId: 'z', approvedAt: '2026-01-01T00:00:02Z', evidence: { pages: [], issues: [], involved: [] } });
  assert.equal(third.seq, 3);
  assert.equal(third.prevHash, second.hash);
  assert.equal((await receiptsLib.verifyChain()).ok, true);
});

test('Receipts: a head that lags behind a valid chain is repaired, but a removed receipt is still detected', async () => {
  const a = await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'A-1', approverId: 'x', approvedAt: '2026-01-01T00:00:00Z', evidence: { pages: [], issues: [], involved: [] } });
  await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'B-1', approverId: 'y', approvedAt: '2026-01-01T00:00:01Z', evidence: { pages: [], issues: [], involved: [] } });
  await kvs.set('chain:head', { seq: 1, hash: a.hash }); // lagging head
  assert.equal((await receiptsLib.verifyChain()).ok, true);
  assert.equal((await kvs.get('chain:head')).seq, 2);
  kvs.store.delete('receipt:0000000002'); // removing the newest receipt
  assert.equal((await receiptsLib.verifyChain()).ok, false);
});

/* ------------------------------ chain anchor ------------------------------ */

test('Anchor: the chain head is written to Confluence and checked; a rebuilt chain is caught', async () => {
  const anchorLib = await import('../src/lib/record/anchor.js');
  const mk = (k) => receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: k, approverId: 'x', approvedAt: '2026-01-01T00:00:00Z', evidence: { pages: [], issues: [], involved: [] } });
  await mk('A-1');
  await mk('B-1');
  assert.equal(await anchorLib.checkAnchor(), null, 'nothing anchored yet');
  const res = await call('anchorNow', {}, 'admin').catch((e) => ({ error: e.message }));
  assert.match(String(res.error || ''), /space key/i, 'needs an Audit Room space first');
  kvs.store.set('config', { auditSpaceKey: 'AUD' });
  const ok = await call('anchorNow', {}, 'admin');
  assert.equal(ok.ok, true);
  assert.equal(ok.seq, 2);
  assert.equal((await anchorLib.checkAnchor()).ok, true);
  assert.equal((await call('getAdmin', {}, 'admin')).home.setup.find((s) => s.id === 'anchor').status, 'done');

  // An insider rebuilds the whole chain with new, self-consistent fingerprints.
  kvs.store.delete('receipt:0000000001');
  kvs.store.delete('receipt:0000000002');
  kvs.store.delete('chain:head');
  await mk('FAKE-1');
  await mk('FAKE-2');
  assert.equal((await receiptsLib.verifyChain()).ok, true, 'the rebuilt chain is internally consistent');
  const check = await anchorLib.checkAnchor();
  assert.equal(check.ok, false, 'but it no longer matches the Confluence anchor');
  assert.match(check.reason, /does not match the fingerprint anchored/);
  const admin = await call('getAdmin', {}, 'admin');
  assert.ok(admin.home.alerts.some((a) => /anchor mismatch/i.test(a.text)));
});

test('Anchor: a broken chain is never anchored', async () => {
  kvs.store.set('config', { auditSpaceKey: 'AUD' });
  const r = await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'A-1', approverId: 'x', approvedAt: '2026-01-01T00:00:00Z', evidence: { pages: [], issues: [], involved: [] } });
  await kvs.set('receipt:0000000001', { ...r, approverId: 'tampered' });
  const res = await call('anchorNow', {}, 'admin');
  assert.equal(res.ok, false);
  assert.match(res.error, /chain is broken/);
});
