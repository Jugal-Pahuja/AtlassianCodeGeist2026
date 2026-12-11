/**
 * Tests for the admin Home: setup checklist, headline numbers, recent
 * activity, alerts, the "approval check is active" signal and the space list.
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
let defs;
let setup;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ handler: defs } = await import('../src/resolvers.js'));
  setup = await import('../src/lib/reports/setup.js');
});

const user = (accountId) => ({ accountId, accountType: 'atlassian' });

beforeEach(() => {
  kvs.store.clear();
  kvs.store.set('config', { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, codeEvidenceMinRisk: 'NEVER' });
  fake = createSite();
  fake.site.issues['OPS-1'] = {
    key: 'OPS-1', id: '60001',
    fields: {
      summary: 'Copy change', description: null, status: { name: 'Ready', statusCategory: { key: 'indeterminate' } },
      project: { key: 'OPS' }, issuetype: { name: 'Task' }, created: '2026-11-20T09:00:00.000Z', updated: '2026-11-20T09:00:00.000Z',
      issuelinks: [], subtasks: [], labels: [], creator: user('priya'), reporter: user('priya'), assignee: null,
    },
  };
  fake.site.changelogs['OPS-1'] = [];
  fake.site.remoteLinks['OPS-1'] = [];
  fake.site.admins.add('admin');
});

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId } });
};

test('Home: a fresh install shows what to set up, with the right fix for each step', () => {
  const h = setup.buildHome({ config: { codeEvidenceMinRisk: 'HIGH' }, now: new Date('2026-12-01T00:00:00Z') });
  const byId = Object.fromEntries(h.setup.map((s) => [s.id, s]));
  assert.equal(byId.validator.status, 'todo');
  assert.equal(byId.validator.fix, 'workflow');
  assert.equal(byId.space.fix, 'settings:audit');
  assert.equal(byId.secret.status, 'todo');
  assert.equal(byId.cab.status, 'optional', 'Change Autopilot off: CAB not needed');
  assert.equal(byId.twg.status, 'optional');
  assert.equal(h.tone, 'warning');
  assert.match(h.headline, /almost ready: 3 setup steps left/);
});

test('Home: Change Autopilot on with no CAB members is a required step; code evidence NEVER makes the secret optional', () => {
  const h = setup.buildHome({ config: { changeAutopilot: true, cabMembers: [], codeEvidenceMinRisk: 'NEVER' } });
  const byId = Object.fromEntries(h.setup.map((s) => [s.id, s]));
  assert.equal(byId.cab.status, 'todo');
  assert.equal(byId.cab.fix, 'settings:people');
  assert.equal(byId.secret.status, 'optional');
});

test('Home: numbers, newest-first activity with plain reasons, and alerts', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const receipts = [
    { seq: 1, kind: 'NORMAL', issueKey: 'PAY-1', approverId: 'rahul', signoffs: ['rahul'], approvedAt: '2026-11-30T10:00:00Z', evidence: { involved: ['priya'] } },
    { seq: 2, kind: 'NORMAL', issueKey: 'PAY-2', approverId: 'priya', signoffs: ['priya'], approvedAt: '2026-11-30T11:00:00Z', evidence: { involved: ['priya'] } },
    { seq: 3, kind: 'BYPASS', issueKey: 'PAY-3', approverId: 'sam', approvedAt: '2026-11-30T12:00:00Z' },
    { seq: 4, kind: 'CONFIG_CHANGE', issueKey: 'VAULTGATE-SETTINGS', approvedAt: '2026-11-30T13:00:00Z' },
  ];
  const blocks = [{ issueKey: 'PAY-9', reason: 'SOD', approverId: 'dev', at: '2026-11-30T14:00:00Z' }, { issueKey: 'OLD-1', reason: 'SOD', at: '2026-09-01T00:00:00Z' }];
  const h = setup.buildHome({ receipts, blocks, breakGlass: [{ deadline: '2026-11-01T00:00:00Z' }], verification: { ok: true }, now });
  const t = Object.fromEntries(h.tiles.map((x) => [x.id, x]));
  assert.equal(t.approvals.value, '2');
  assert.equal(t.independent.value, '50%');
  assert.equal(t.blocked.value, '1', 'only the last 30 days');
  assert.equal(t.bypasses.value, '1');
  assert.equal(t.bypasses.bad, true);
  assert.deepEqual(h.recent.map((r) => r.issueKey).slice(0, 3), ['PAY-9', 'PAY-3', 'PAY-2']);
  assert.match(h.recent[0].text, /the approver worked on this release/);
  assert.ok(!h.recent.some((r) => r.issueKey === 'VAULTGATE-SETTINGS'));
  assert.ok(h.alerts.some((a) => /skipped VaultGate/.test(a.text)));
  assert.ok(h.alerts.some((a) => /overdue/.test(a.text)));
  assert.equal(h.tone, 'danger');
});

test('Home: a broken chain is the headline', () => {
  const h = setup.buildHome({ verification: { ok: false, brokenAt: 7 } });
  assert.match(h.headline, /receipt chain is broken/);
  assert.equal(h.setup.find((s) => s.id === 'chain').status, 'todo');
});

test('Home e2e: once the approval check runs, the setup step turns green with the project', async () => {
  assert.equal((await call('getAdmin', {}, 'admin')).home.setup.find((s) => s.id === 'validator').status, 'todo');
  await validate({ issue: { key: 'OPS-1', id: '60001' }, user: { accountId: 'rahul' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  const step = (await call('getAdmin', {}, 'admin')).home.setup.find((s) => s.id === 'validator');
  assert.equal(step.status, 'done');
  assert.match(step.detail, /OPS-1/);
  assert.match(step.detail, /Projects seen: OPS/);
});

test('Spaces list for the Audit Room picker is admin-only', async () => {
  await assert.rejects(() => call('listSpaces', {}, 'priya'));
  const r = await call('listSpaces', {}, 'admin');
  assert.deepEqual(r.spaces.map((s) => s.key), ['AUD']);
});
