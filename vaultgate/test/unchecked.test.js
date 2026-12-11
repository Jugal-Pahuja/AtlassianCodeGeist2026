/**
 * Tests for NOT CHECKED (part of the release could not be read) and the two
 * readiness suggestions (open blockers, unticked spec checklist items).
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
let receiptsLib;
let auditor;
let policy;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  receiptsLib = await import('../src/lib/record/receipts.js');
  auditor = await import('../src/lib/record/auditor.js');
  policy = await import('../src/lib/rules/policy.js');
});

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const BASE = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, requirePromise: false, codeEvidenceMinRisk: 'NEVER' };

beforeEach(() => {
  kvs.store.clear();
  kvs.store.set('config', BASE);
  fake = createSite();
  fake.site.issues['OPS-1'] = {
    key: 'OPS-1', id: '80001',
    fields: {
      summary: 'Copy change', description: null, status: { name: 'Ready', statusCategory: { key: 'indeterminate' } },
      project: { key: 'OPS' }, issuetype: { name: 'Task' }, created: '2026-11-20T09:00:00.000Z', updated: '2026-11-20T09:00:00.000Z',
      issuelinks: [], subtasks: [], labels: [], creator: user('lead'), reporter: user('lead'), assignee: null,
    },
  };
  fake.site.changelogs['OPS-1'] = [];
  // Linked to Confluence page 999, which VaultGate cannot read (it does not exist here).
  fake.site.remoteLinks['OPS-1'] = [{ globalId: 'appId=a&pageId=999', application: { type: 'com.atlassian.confluence' }, object: { url: 'https://s.atlassian.net/wiki/spaces/X/pages/999/Spec' } }];
});

async function approve(by) {
  const v = await validate({ issue: { key: 'OPS-1', id: '80001' }, user: { accountId: by }, transition: { from: { id: '1' }, to: { id: '2' } } });
  if (!v.result) return v;
  fake.site.issues['OPS-1'].fields.status = { name: 'Approved', statusCategory: { key: 'indeterminate' } };
  await onIssueUpdated({
    eventType: 'avi:jira:updated:issue', atlassianId: by, eventCreatedDate: new Date().toISOString(),
    issue: { id: '80001', key: 'OPS-1', fields: fake.site.issues['OPS-1'].fields },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready', toString: 'Approved', to: '2' }] },
  });
  return v;
}

test('NOT CHECKED: an unreadable linked spec blocks approval by default, with the reason', async () => {
  const v = await approve('rahul');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /could not read part of this release/);
  assert.match(v.errorMessage, /Confluence page 999/);
});

test('NOT CHECKED: in warn-only mode it is allowed, and audit answers say NOT_CHECKED, not OK', async () => {
  kvs.store.set('config', { ...BASE, blockOnUnreadable: false });
  assert.equal((await approve('rahul')).result, true);
  const receipts = await receiptsLib.loadAllReceipts();
  assert.equal(receipts[0].evidence.unchecked[0].ref, '999');
  const { requests } = auditor.parseRequests('id,project\nA,OPS');
  const result = auditor.answerRequests(requests, receipts);
  assert.equal(result.answers[0].status, 'NOT_CHECKED');
  assert.match(result.answers[0].receipts[0].notChecked[0], /page 999/);
  assert.equal(result.totals.NOT_CHECKED, 1);
});

test('NOT CHECKED: a real involvement reason is still reported first', async () => {
  const v = await approve('lead');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /You created this ticket|you worked on this release/i);
});

test('Audit answers name the failed control id', () => {
  let prev = receiptsLib.GENESIS;
  const r = { kind: 'NORMAL', issueKey: 'PAY-1', projectKey: 'PAY', summary: 'x', approverId: 'p', signoffs: ['p'], approvedAt: '2026-08-10T10:00:00.000Z', evidence: { involved: ['p'], pages: [] }, seq: 1, prevHash: prev, writtenAt: 'w' };
  r.hash = receiptsLib.computeReceiptHash(r);
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const [a] = auditor.answerRequests(requests, [r]).answers;
  assert.equal(a.status, 'EXCEPTION');
  assert.match(a.receipts[0].failed[0], /^VG-SOD-1: /);
  assert.deepEqual(a.receipts[0].failedControls, ['VG-SOD-1']);
});

test('Readiness suggestions: open blocking tickets and unticked spec checklist items', () => {
  const evidence = {
    root: { text: 'rollback plan, tested', labels: [], openBlockers: ['OPS-9'] },
    pages: [{ ok: true, title: 'Spec', openTasks: 2 }],
    issues: [{}, {}],
  };
  const pre = policy.runPrecheck(evidence, { level: 'LOW' });
  const byId = Object.fromEntries(pre.checks.map((c) => [c.id, c]));
  assert.equal(byId.blockers.ok, false);
  assert.equal(byId.blockers.required, false, 'a suggestion, not a block');
  assert.match(byId.blockers.fix, /OPS-9/);
  assert.equal(byId['spec-tasks'].ok, false);
  assert.match(byId['spec-tasks'].fix, /"Spec" \(2 open\)/);
  assert.equal(pre.failedRequired.length, 0, 'suggestions never block approval');
  const clean = policy.runPrecheck({ root: { text: 'rollback, tested', labels: [], openBlockers: [] }, pages: [{ ok: true, title: 'S', openTasks: 0 }], issues: [{}, {}] }, { level: 'LOW' });
  assert.ok(clean.checks.find((c) => c.id === 'blockers').ok && clean.checks.find((c) => c.id === 'spec-tasks').ok);
});
