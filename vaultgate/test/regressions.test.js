/**
 * Regression tests for issues found in the read-only audit:
 *   1a  rule-change search must only show tickets the asking user can see
 *   1b  rule-change drafts need project access, are capped per person, and
 *       waiting drafts are never dropped
 *   2   a leftover validator snapshot must not turn a DIFFERENT status
 *       change into an approval receipt
 *   4   an issue event without change details must not crash the handler
 *   6   buddy rings are cached and only rebuilt when a new receipt arrives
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
let actions;
let receiptsLib;
let insights;
let radar;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  actions = await import('../src/actions.js');
  receiptsLib = await import('../src/lib/record/receipts.js');
  insights = await import('../src/lib/reports/insights.js');
  radar = await import('../src/lib/reports/radar.js');
});

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';

function issue(key, id, fields) {
  return {
    key,
    id,
    fields: {
      summary: `${key} summary`, description: null,
      status: { name: 'Ready for approval', statusCategory: { key: 'indeterminate' } },
      project: { key: key.split('-')[0] }, issuetype: { name: 'Task' },
      created: T0, updated: T0, issuelinks: [], subtasks: [], labels: [], ...fields,
    },
  };
}

function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['OPS-1'] = issue('OPS-1', '50001', { creator: user('priya'), reporter: user('priya'), assignee: null });
  s.issues['SEC-9'] = issue('SEC-9', '50009', { summary: 'Secret card storage project', creator: user('sec'), reporter: user('sec'), assignee: null });
  s.changelogs['OPS-1'] = [];
  s.remoteLinks['OPS-1'] = [];
  s.assignable = ['priya', 'rahul', 'meera'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

const BASE = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, requirePromise: false, codeEvidenceMinRisk: 'NEVER' };

beforeEach(() => {
  kvs.store.clear();
  kvs.store.set('config', BASE);
  seedSite();
});

const action = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return actions[name](payload, { principal: accountId ? { accountId } : undefined });
};

function statusEvent(key, by, { to, changelogId = `c-${Math.random()}` } = {}) {
  const i = fake.site.issues[key];
  return {
    eventType: 'avi:jira:updated:issue', atlassianId: by, eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status, project: i.fields.project, summary: i.fields.summary } },
    changelog: { id: changelogId, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready', toString: 'Somewhere', to }] },
  };
}

/* =============================== 1a =============================== */

test('1a: the rule-change search runs as the user and never shows tickets they cannot see', async () => {
  fake.site.searchResults['card storage'] = ['OPS-1', 'SEC-9'];
  fake.site.privateIssues['SEC-9'] = ['sec'];
  const asRahul = await action('findAffectedReleasesAction', { keywords: 'card storage' }, 'rahul');
  assert.deepEqual(asRahul.releases.map((r) => r.issueKey), ['OPS-1']);
  assert.deepEqual(fake.site.searchesAs, ['user']);
  const asSec = await action('findAffectedReleasesAction', { keywords: 'card storage' }, 'sec');
  assert.deepEqual(asSec.releases.map((r) => r.issueKey).sort(), ['OPS-1', 'SEC-9']);
});

/* =============================== 1b =============================== */

test('1b: drafting tasks needs access to the target project', async () => {
  fake.site.projectBrowsers.SEC = ['sec'];
  const refused = await action('draftRuleTasksAction', { title: 'x', todos: 'a', projectKey: 'SEC' }, 'rahul');
  assert.equal(refused.ok, false);
  assert.match(refused.error, /do not have access to Jira project SEC/);
  const ok = await action('draftRuleTasksAction', { title: 'x', todos: 'a', projectKey: 'SEC' }, 'sec');
  assert.equal(ok.ok, true);
});

test('1b: one person can only have a limited number of drafts waiting', async () => {
  for (let i = 0; i < radar.MAX_OPEN_DRAFTS_PER_PERSON; i += 1) {
    assert.equal((await action('draftRuleTasksAction', { title: `t${i}`, todos: 'a', projectKey: 'OPS' }, 'spammer')).ok, true);
  }
  const over = await action('draftRuleTasksAction', { title: 'too many', todos: 'a', projectKey: 'OPS' }, 'spammer');
  assert.equal(over.ok, false);
  assert.match(over.error, /drafts waiting/);
  // Someone else is not affected.
  assert.equal((await action('draftRuleTasksAction', { title: 'real', todos: 'a', projectKey: 'OPS' }, 'rahul')).ok, true);
});

test('1b: waiting drafts are never dropped when the list is trimmed', async () => {
  // 60 decided drafts from the past plus one waiting draft.
  const old = Array.from({ length: 60 }, (_, i) => ({ id: `old-${i}`, status: 'REJECTED', draftedBy: 'x', at: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z` }));
  kvs.store.set('task-drafts', [{ id: 'keep-me', status: 'DRAFT', draftedBy: 'rahul', at: '2025-01-01T00:00:00.000Z' }, ...old]);
  await action('draftRuleTasksAction', { title: 'new', todos: 'a', projectKey: 'OPS' }, 'meera');
  const drafts = await kvs.get('task-drafts');
  assert.ok(drafts.some((d) => d.id === 'keep-me'), 'the waiting draft survived');
  assert.equal(drafts.filter((d) => d.status === 'REJECTED').length, 50);
});

/* =============================== 2 =============================== */

test('2: a leftover snapshot does not turn a different status change into an approval', async () => {
  // VaultGate checks the move to status 2 (approved)... but another validator refuses it.
  const v = await validate({ issue: { key: 'OPS-1', id: '50001' }, user: { accountId: 'rahul' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  assert.equal(v.result, true);
  // Minutes later the same person moves the ticket somewhere else (status 3).
  await onIssueUpdated(statusEvent('OPS-1', 'rahul', { to: '3' }));
  assert.equal((await receiptsLib.loadAllReceipts()).length, 0, 'no receipt for the wrong move');
  // The real approval (status 2) still works while the snapshot is valid.
  await onIssueUpdated(statusEvent('OPS-1', 'rahul', { to: '2' }));
  const all = await receiptsLib.loadAllReceipts();
  assert.equal(all.length, 1);
  assert.equal(all[0].kind, 'NORMAL');
});

/* =============================== 4 =============================== */

test('4: an issue event without change details does not crash', async () => {
  kvs.store.set('active', { 'OPS-1': 1 });
  await onIssueUpdated({ eventType: 'avi:jira:updated:issue', atlassianId: 'rahul', issue: { id: '50001', key: 'OPS-1', fields: {} } });
  assert.ok(true);
});

/* =============================== 6 =============================== */

test('6: buddy rings are cached and rebuilt only when the chain moves on', async () => {
  const cfg = { buddyMinApprovals: 2, buddyWindowDays: 90 };
  const now = new Date('2026-12-01T10:00:00.000Z');
  const first = await insights.getBuddyRingsCached(cfg, now);
  assert.deepEqual(first, []);
  const cached = await kvs.get('rings-cache');
  assert.ok(cached.stamp.startsWith('0|'));

  // Same chain head, same day: the cached value is used (even a planted one).
  await kvs.set('rings-cache', { stamp: cached.stamp, rings: ['from-cache'] });
  assert.deepEqual(await insights.getBuddyRingsCached(cfg, now), ['from-cache']);

  // A new receipt moves the chain head: rebuilt from the receipts.
  await receiptsLib.appendReceipt({ kind: 'NORMAL', issueKey: 'OPS-1', approverId: 'a', ownerId: 'b', approvedAt: now.toISOString(), evidence: { pages: [], issues: [], involved: [] } });
  assert.deepEqual(await insights.getBuddyRingsCached(cfg, now), []);
  assert.ok((await kvs.get('rings-cache')).stamp.startsWith('1|'));

  // A new day also rebuilds (the rings use a time window).
  await kvs.set('rings-cache', { stamp: (await kvs.get('rings-cache')).stamp, rings: ['stale'] });
  assert.deepEqual(await insights.getBuddyRingsCached(cfg, new Date('2026-12-02T10:00:00.000Z')), []);
});
