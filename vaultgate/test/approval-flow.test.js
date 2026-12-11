/**
 * End-to-end tests for Part A (F1–F6), running the REAL handlers
 * (validator, event handlers, daily sweep, resolvers) against an in-memory
 * fake Jira + Confluence site and fake Forge storage.
 *
 * Run with:  npm test
 */
import { test, mock, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createKvs, WhereConditions, createSite, FakeResolver, fakeGraph } from './fakes.js';

const kvs = createKvs();
let fake = createSite();

// Route the Forge packages to the fakes BEFORE the app code is imported.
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
let onPageUpdated;
let sweep;
let defs;
let verifyChain;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated, onPageUpdated } = await import('../src/events.js'));
  ({ sweep } = await import('../src/scheduled.js'));
  ({ handler: defs } = await import('../src/resolvers.js'));
  ({ verifyChain } = await import('../src/lib/record/receipts.js'));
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
      ...fields,
    },
  };
}

/**
 * The story:
 *   PAY-1 "Change payment retry limits" — created by Priya, assigned to Dev,
 *     description edited by Sam, child of EPIC-1 (created by Lead),
 *     linked to PAY-2 (created by Olga), and linked to Confluence page 100
 *     "Payment retry policy" (v1 by Priya, v2 by Ana).
 *   Rahul touched nothing -> the only independent approver.
 */
function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['PAY-1'] = issue('PAY-1', '10001', {
    summary: 'Change payment retry limits',
    creator: user('priya'),
    reporter: user('priya'),
    assignee: user('dev'),
    parent: { key: 'EPIC-1' },
    issuelinks: [{ type: { outward: 'relates to', inward: 'relates to' }, outwardIssue: { key: 'PAY-2' } }],
  });
  s.issues['EPIC-1'] = issue('EPIC-1', '10000', { creator: user('lead'), reporter: user('lead'), assignee: null, issuetype: { name: 'Epic' } });
  s.issues['PAY-2'] = issue('PAY-2', '10002', { creator: user('olga'), reporter: user('olga'), assignee: null });
  s.changelogs['PAY-1'] = [
    { id: '1', author: user('sam'), created: '2026-11-21T09:00:00.000Z', items: [{ field: 'description', fieldId: 'description' }] },
    { id: '2', author: user('dev'), created: '2026-11-22T09:00:00.000Z', items: [{ field: 'status', fieldId: 'status' }] },
    { id: '3', author: user('dev'), created: '2026-11-22T09:05:00.000Z', items: [{ field: 'Rank', fieldId: 'customfield_10019' }] },
  ];
  s.remoteLinks['PAY-1'] = [{
    globalId: 'appId=abc&pageId=100',
    application: { type: 'com.atlassian.confluence' },
    object: { url: 'https://site.atlassian.net/wiki/spaces/RISK/pages/100/Payment+retry+policy' },
  }];
  s.pages['100'] = {
    title: 'Payment retry policy',
    versions: [
      { number: 1, authorId: 'priya', createdAt: '2026-11-19T09:00:00.000Z', body: '<p>Retries: 5</p><p>Backoff: 2s</p>' },
      { number: 2, authorId: 'ana', createdAt: '2026-11-19T10:00:00.000Z', body: '<p>Retries: 3</p><p>Backoff: 2s</p>' },
    ],
  };
  s.assignable = ['priya', 'dev', 'sam', 'rahul', 'meera'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

/** Simulate Jira firing "issue updated" after a status change by `by`. */
function statusEvent(key, by, toStatus = 'Approved', category = 'indeterminate', at = new Date().toISOString()) {
  const i = fake.site.issues[key];
  i.fields.status = { name: toStatus, statusCategory: { key: category } };
  return {
    eventType: 'avi:jira:updated:issue',
    atlassianId: by,
    eventCreatedDate: at,
    issue: { id: i.id, key, fields: { status: i.fields.status } },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready for approval', toString: toStatus }] },
  };
}

/** Run the whole approval flow: validator, then the status-change event. */
async function approve(key, by, at) {
  const v = await validate({ issue: { key, id: fake.site.issues[key].id }, user: { accountId: by }, transition: { from: { id: '1' }, to: { id: '2' } } });
  if (!v.result) return v;
  await onIssueUpdated(statusEvent(key, by, 'Approved', 'indeterminate', at));
  return v;
}

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};

const PART_A = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, requirePromise: false };

beforeEach(() => {
  kvs.store.clear();
  // Part A behaviour only: one sign-off, pre-check advisory, no fast-lane pings.
  // (Part B rules are tested in partb.test.js.)
  kvs.store.set('config', PART_A);
  seedSite();
});

/* -------------------------------- F1 -------------------------------- */

test('F1: blocks everyone involved, directly or up to 2 steps back', async () => {
  const cases = {
    priya: /You created this ticket/,
    dev: /You are assigned to this ticket/,
    sam: /You edited this ticket \(description\)/,
    ana: /You edited the linked doc "Payment retry policy" \(v2\)/,
    lead: /You created parent EPIC-1/,
    olga: /You created linked \(relates to\) PAY-2/,
  };
  for (const [who, reason] of Object.entries(cases)) {
    const result = await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: who } });
    assert.equal(result.result, false, `${who} should be blocked`);
    assert.match(result.errorMessage, reason, `${who} reason`);
  }
});

test('F1: Rank/status moves are not "editing the work"', async () => {
  // Dev only moved the card + is assignee; remove the assignment and Dev becomes independent.
  fake.site.issues['PAY-1'].fields.assignee = null;
  const result = await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'dev' } });
  assert.equal(result.result, true);
});

test('F1: allows an independent approver and saves a pending snapshot', async () => {
  const result = await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'rahul' } });
  assert.equal(result.result, true);
  const pending = await kvs.get('pending:10001');
  assert.equal(pending.approverId, 'rahul');
  assert.equal(pending.evidence.pages[0].version, 2);
});

test('F1: depth setting limits how far back it looks', async () => {
  await kvs.set('config', { ...PART_A, depth: 1 });
  // At depth 1 the parent epic is still checked (1 step)...
  assert.equal((await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'lead' } })).result, false);
  // ...and a grandparent would not be. Add EPIC-1's parent created by "cfo".
  fake.site.issues['EPIC-1'].fields.parent = { key: 'INIT-1' };
  fake.site.issues['INIT-1'] = issue('INIT-1', '9999', { creator: user('cfo'), reporter: user('cfo') });
  assert.equal((await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'cfo' } })).result, true);
  await kvs.set('config', { ...PART_A, depth: 2 });
  assert.equal((await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'cfo' } })).result, false);
});

test('F1: fail-closed when the check itself breaks', async () => {
  delete fake.site.issues['PAY-1'];
  const closed = await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'rahul' } });
  assert.equal(closed.result, false);
  assert.match(closed.errorMessage, /fail-closed/);
  // Hard lock: even if "failClosed: false" is stored (old version, manual
  // edit, bug), VaultGate still refuses on error.
  await kvs.set('config', { failClosed: false });
  const stillClosed = await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'rahul' } });
  assert.equal(stillClosed.result, false);
  assert.match(stillClosed.errorMessage, /fail-closed/);
});

/* -------------------------------- F3 -------------------------------- */

test('F3: an approval writes receipt #1, state, JQL property and a comment', async () => {
  await approve('PAY-1', 'rahul');
  const r = await kvs.get('receipt:0000000001');
  assert.equal(r.seq, 1);
  assert.equal(r.approverId, 'rahul');
  assert.equal(r.prevHash, 'GENESIS');
  assert.equal(r.evidence.pages[0].version, 2);
  assert.deepEqual(r.evidence.involved.sort(), ['ana', 'dev', 'lead', 'olga', 'priya', 'sam']);
  assert.deepEqual(await kvs.get('chain:head'), { seq: 1, hash: r.hash });
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  assert.equal(fake.site.properties['PAY-1:vaultgate'].state, 'CLEARED');
  const comment = JSON.stringify(fake.site.comments.at(-1).body);
  assert.match(comment, /VaultGate receipt #1/);
});

test('F3: a status change by someone other than the checked approver writes no receipt', async () => {
  await validate({ issue: { key: 'PAY-1', id: '10001' }, user: { accountId: 'rahul' } });
  await onIssueUpdated(statusEvent('PAY-1', 'mallory'));
  assert.equal(await kvs.get('receipt:0000000001'), undefined);
});

test('F3: receipts chain together and tampering is detected and restorable', async () => {
  fake.site.issues['PAY-3'] = issue('PAY-3', '10003', { creator: user('priya'), reporter: user('priya') });
  fake.site.issues['PAY-4'] = issue('PAY-4', '10004', { creator: user('priya'), reporter: user('priya') });
  await approve('PAY-1', 'rahul');
  await approve('PAY-3', 'meera');
  await approve('PAY-4', 'rahul');
  const r2 = await kvs.get('receipt:0000000002');
  const r1 = await kvs.get('receipt:0000000001');
  assert.equal(r2.prevHash, r1.hash);
  assert.equal((await verifyChain()).ok, true);
  assert.equal((await verifyChain()).count, 3);

  // Admin turns on demo mode and tampers with receipt #2 through the resolver.
  await call('saveSettings', { demoMode: true }, 'admin');
  const broken = await call('demoTamper', { seq: 2 }, 'admin');
  assert.equal(broken.ok, false);
  assert.equal(broken.brokenAt, 2);
  const restored = await call('demoRestore', { seq: 2 }, 'admin');
  assert.equal(restored.ok, true);
});

test('F3: deleting the newest receipt is detected via the chain head', async () => {
  fake.site.issues['PAY-3'] = issue('PAY-3', '10003', { creator: user('priya'), reporter: user('priya') });
  await approve('PAY-1', 'rahul');
  await approve('PAY-3', 'rahul');
  await kvs.delete('receipt:0000000002');
  const result = await verifyChain();
  assert.equal(result.ok, false);
  assert.match(result.reason, /removed from the end/);
});

/* -------------------------------- F4 -------------------------------- */

test('F4: spec edited after approval -> drift, one comment, and a readable diff', async () => {
  await approve('PAY-1', 'rahul');
  fake.site.pages['100'].versions.push({ number: 3, authorId: 'priya', createdAt: new Date().toISOString(), body: '<p>Retries: 10</p><p>Backoff: 2s</p>' });
  const event = { content: { id: '100', version: { number: 3 } }, atlassianId: 'priya', eventCreatedDate: new Date().toISOString() };
  const before = fake.site.comments.length;
  await onPageUpdated(event);
  await onPageUpdated(event); // duplicate delivery must not double-comment
  assert.equal(fake.site.comments.length, before + 1);
  const state = await kvs.get('state:PAY-1');
  // Drift is recorded, then (default setting) the release is sent back for re-approval.
  assert.equal(state.state, 'REOPENED');
  assert.equal(state.drift[0].approvedVersion, 2);
  assert.equal(state.drift[0].newVersion, 3);
  assert.equal(fake.site.properties['PAY-1:vaultgate'].state, 'REOPENED');

  const diff = await call('getDiff', { issueKey: 'PAY-1', pageId: '100', fromVersion: 2, toVersion: 3 }, 'rahul');
  assert.deepEqual(diff.lines.filter((l) => l.kind !== 'same').map((l) => `${l.kind}:${l.text}`), ['removed:Retries: 3', 'added:Retries: 10']);
});

test('F4: ticket edited after approval -> drift; status/rank changes are ignored', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated({ issue: { key: 'PAY-1', id: '10001', fields: {} }, atlassianId: 'dev', changelog: { id: 'x1', items: [{ field: 'Rank' }] } });
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  await onIssueUpdated({ issue: { key: 'PAY-1', id: '10001', fields: {} }, atlassianId: 'sam', changelog: { id: 'x2', items: [{ field: 'description' }] } });
  const state = await kvs.get('state:PAY-1');
  assert.equal(state.state, 'REOPENED');
  assert.equal(state.drift[0].type, 'ticket');
});

test('F4: a changed release is sent back to its previous status and can be re-approved', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated({ issue: { key: 'PAY-1', id: '10001', fields: {} }, atlassianId: 'sam', changelog: { id: 'r1', items: [{ field: 'description' }] } });

  // Moved back to where it was before approval, and no longer the active approval.
  assert.deepEqual(fake.site.moves.at(-1), { issueKey: 'PAY-1', to: 'Ready for approval' });
  const state = await kvs.get('state:PAY-1');
  assert.equal(state.state, 'REOPENED');
  assert.equal(state.movedTo, 'Ready for approval');
  assert.equal((await kvs.get('active'))['PAY-1'], undefined);
  assert.ok(fake.site.comments.some((c) => /moved back to .{0,2}Ready for approval/.test(JSON.stringify(c.body))));

  // The panel treats it as not approved and explains why.
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(o.receipt, null);
  assert.equal(o.reopened.previousSeq, 1);

  // The previous approver did not make the change, so they may approve again.
  const v = await approve('PAY-1', 'rahul');
  assert.equal(v.result, true);
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  assert.equal((await kvs.get('active'))['PAY-1'], 2);
});

test('F4: with "send back" turned off, a changed release only drifts', async () => {
  await call('saveSettings', { reopenOnDrift: false }, 'admin');
  await approve('PAY-1', 'rahul');
  await onIssueUpdated({ issue: { key: 'PAY-1', id: '10001', fields: {} }, atlassianId: 'sam', changelog: { id: 'r2', items: [{ field: 'description' }] } });
  assert.equal((await kvs.get('state:PAY-1')).state, 'DRIFT');
  assert.ok(!(fake.site.moves || []).length);
});

test('F4: daily sweep expires stale approvals and marks shipped ones', async () => {
  fake.site.issues['PAY-3'] = issue('PAY-3', '10003', { creator: user('priya'), reporter: user('priya') });
  await approve('PAY-1', 'rahul', '2026-10-01T09:00:00.000Z'); // old approval
  await approve('PAY-3', 'rahul');
  fake.site.issues['PAY-3'].fields.status = { name: 'Done', statusCategory: { key: 'done' } };
  await sweep();
  assert.equal((await kvs.get('state:PAY-1')).state, 'EXPIRED');
  assert.equal((await kvs.get('state:PAY-3')).state, 'SHIPPED');
  assert.deepEqual(await kvs.get('active'), {});
  assert.ok(fake.site.comments.some((c) => /approval expired/.test(JSON.stringify(c.body))));
});

test('F4: moving to Done marks the release shipped (no more drift alerts)', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated(statusEvent('PAY-1', 'dev', 'Done', 'done'));
  assert.equal((await kvs.get('state:PAY-1')).state, 'SHIPPED');
  fake.site.pages['100'].versions.push({ number: 3, authorId: 'priya', createdAt: new Date().toISOString(), body: '<p>x</p>' });
  await onPageUpdated({ content: { id: '100', version: { number: 3 } }, atlassianId: 'priya' });
  assert.equal((await kvs.get('state:PAY-1')).state, 'SHIPPED');
});

test('F4: pulling an approved release back to Backlog withdraws the approval', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated(statusEvent('PAY-1', 'dev', 'Backlog', 'new'));
  const state = await kvs.get('state:PAY-1');
  assert.equal(state.state, 'REOPENED');
  assert.equal(state.withdrawn.by, 'dev');
  assert.equal(state.withdrawn.to, 'Backlog');
  assert.equal((await kvs.get('active'))['PAY-1'], undefined);
  assert.ok(fake.site.comments.some((c) => /approval withdrawn/.test(JSON.stringify(c.body))));
  // The receipt stays in the chain as history; the panel no longer says "cleared".
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(o.receipt, null);
  assert.equal(o.reopened.previousSeq, 1);
  assert.equal(o.reopened.withdrawn.to, 'Backlog');
  // A fresh independent approval writes a new receipt.
  const v = await approve('PAY-1', 'rahul');
  assert.equal(v.result, true);
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  assert.equal((await kvs.get('active'))['PAY-1'], 2);
});

test('F4: moving back to the status it was approved from also withdraws it', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated(statusEvent('PAY-1', 'dev', 'Ready for approval', 'indeterminate'));
  assert.equal((await kvs.get('state:PAY-1')).state, 'REOPENED');
});

test('F4: moving forward to another in-progress status keeps the approval', async () => {
  await approve('PAY-1', 'rahul');
  await onIssueUpdated(statusEvent('PAY-1', 'dev', 'Deploying', 'indeterminate'));
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  assert.equal((await kvs.get('active'))['PAY-1'], 1);
});

/* ---------------------------- F5 / F6 panel ---------------------------- */

test('F5/F6: panel overview for a blocked viewer explains why and suggests independent approvers', async () => {
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'ana');
  assert.equal(o.viewerDecision.allowed, false);
  assert.match(o.viewerDecision.violations[0].detail, /Payment retry policy/);
  assert.deepEqual(o.suggestions.map((s) => s.accountId).sort(), ['meera', 'rahul']);
  assert.equal(o.evidence.pages[0].title, 'Payment retry policy');
  assert.ok(o.people.find((p) => p.accountId === 'lead').closestHop === 1);
  assert.equal(o.receipt, null);
});

test('F5: panel overview after approval shows a verified receipt and live drift', async () => {
  await approve('PAY-1', 'rahul');
  let o = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(o.receipt.seq, 1);
  assert.equal(o.receipt.check.ok, true);
  assert.equal(o.liveDrift.length, 0);
  fake.site.pages['100'].versions.push({ number: 3, authorId: 'priya', createdAt: new Date().toISOString(), body: '<p>x</p>' });
  o = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.deepEqual(o.liveDrift[0], { type: 'page', pageId: '100', title: 'Payment retry policy', approvedVersion: 2, newVersion: 3 });
});

test('F6: "Ask to approve" refuses involved people and comments for independent ones', async () => {
  await assert.rejects(call('requestApproval', { issueKey: 'PAY-1', accountId: 'sam' }, 'priya'), /involved/);
  await call('requestApproval', { issueKey: 'PAY-1', accountId: 'rahul' }, 'priya');
  const c = fake.site.comments.at(-1);
  assert.equal(c.asUser, true);
  assert.match(JSON.stringify(c.body), /independent approver/);
});

test('Security: panel refuses users who cannot view the issue; admin actions need admin', async () => {
  fake.site.viewers = new Set(['rahul']);
  await assert.rejects(call('getOverview', { issueKey: 'PAY-1' }, 'outsider'), /permission/);
  await assert.rejects(call('getAdmin', {}, 'rahul'), /administrators/);
  await assert.rejects(call('saveSettings', { depth: 3 }, 'rahul'), /administrators/);
});

/* -------------------------------- F2 -------------------------------- */

test('F2: admin page shows buddy rings and rubber stamps from the receipt chain', async () => {
  // Two people who keep approving each other's work.
  for (const [key, id, owner, approver] of [['A-1', '1', 'x', 'y'], ['A-2', '2', 'x', 'y'], ['B-1', '3', 'y', 'x'], ['B-2', '4', 'y', 'x']]) {
    fake.site.issues[key] = issue(key, id, { creator: user('bot'), reporter: user('bot'), assignee: user(owner) });
    await approve(key, approver);
  }
  const admin = await call('getAdmin', {}, 'admin');
  assert.equal(admin.verification.ok, true);
  assert.equal(admin.rings.length, 1);
  assert.deepEqual([admin.rings[0].a, admin.rings[0].b].sort(), ['x', 'y']);

  // Rubber stamp: approved seconds after reaching the approval status.
  fake.site.issues['R-1'] = issue('R-1', '50', { creator: user('bot'), reporter: user('bot') });
  fake.site.changelogs['R-1'] = [{ id: '9', author: user('bot'), created: new Date(Date.now() - 5000).toISOString(), items: [{ field: 'status', fieldId: 'status' }] }];
  await approve('R-1', 'rahul');
  const admin2 = await call('getAdmin', {}, 'admin');
  assert.equal(admin2.rubberStamps.length, 1);
  assert.ok(admin2.rubberStamps[0].seconds < 60);
});

test('Settings are clamped so a typo cannot disable the firewall', async () => {
  const res = await call('saveSettings', { depth: 99, expiryDays: -5, rubberStampSeconds: 'abc' }, 'admin');
  assert.equal(res.applied, true);
  const saved = await kvs.get('config');
  assert.equal(saved.depth, 3);
  assert.equal(saved.expiryDays, 1);
  assert.equal(saved.rubberStampSeconds, 60);
});
