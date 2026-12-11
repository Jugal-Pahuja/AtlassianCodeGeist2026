/**
 * Tests for the Review room: the approver sees exactly what they are
 * approving; VaultGate quietly records what was reviewed; observations go to
 * auditors; nothing blocks unless the bank switches "requireReviewRoom" on.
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
let review;
let auditor;
let receiptsLib;

before(async () => {
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  ({ handler: defs } = await import('../src/resolvers.js'));
  review = await import('../src/lib/change/review.js');
  auditor = await import('../src/lib/record/auditor.js');
  receiptsLib = await import('../src/lib/record/receipts.js');
});

/* ------------------------------ test site ------------------------------ */

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';

function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['PAY-1'] = {
    key: 'PAY-1',
    id: '10001',
    fields: {
      summary: 'Change payment retry limits',
      description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Lower the retry limit to 3.' }] }] },
      status: { name: 'Ready for approval', statusCategory: { key: 'indeterminate' } },
      project: { key: 'PAY' },
      issuetype: { name: 'Task' },
      created: T0,
      updated: T0,
      issuelinks: [],
      subtasks: [],
      labels: [],
      creator: user('priya'),
      reporter: user('priya'),
      assignee: null,
    },
  };
  s.changelogs['PAY-1'] = [];
  s.remoteLinks['PAY-1'] = [{
    globalId: 'appId=abc&pageId=100',
    application: { type: 'com.atlassian.confluence' },
    object: { url: 'https://site.atlassian.net/wiki/spaces/RISK/pages/100/Payment+retry+policy' },
  }];
  s.pages['100'] = {
    title: 'Payment retry policy',
    versions: [
      { number: 1, authorId: 'priya', createdAt: '2026-11-19T09:00:00.000Z', body: '<p>Retries: 5</p><p>Backoff: 2s</p>' },
    ],
  };
  s.assignable = ['priya', 'rahul', 'meera'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

const BASE = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false, requirePromise: false, codeEvidenceMinRisk: 'NEVER' };

beforeEach(() => {
  kvs.store.clear();
  kvs.store.set('config', BASE);
  seedSite();
});

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};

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

/* ================================ pure ================================ */

test('Fingerprint: changes when the ticket, a doc version or the code changes', () => {
  const ev = { root: { contentHash: 'a' }, pages: [{ id: '1', version: 2, ok: true }], code: { prs: [{ ref: 'r#1', mergeSha: 'abc' }] } };
  const fp = review.reviewFingerprint(ev);
  assert.equal(review.reviewFingerprint(JSON.parse(JSON.stringify(ev))), fp);
  assert.notEqual(review.reviewFingerprint({ ...ev, root: { contentHash: 'b' } }), fp);
  assert.notEqual(review.reviewFingerprint({ ...ev, pages: [{ id: '1', version: 3, ok: true }] }), fp);
  assert.notEqual(review.reviewFingerprint({ ...ev, code: { prs: [{ ref: 'r#1', mergeSha: 'def' }] } }), fp);
});

test('Observations: facts only, and none when the review looks normal', () => {
  const quick = { reviewQuickSeconds: { LOW: 0, MEDIUM: 20, HIGH: 60, CRITICAL: 120 } };
  const obs = review.reviewObservations({
    a: { opened: false },
    b: { opened: true, current: false, durationSeconds: 300, sections: [] },
    c: { opened: true, current: true, durationSeconds: 10, sections: [] },
    d: { opened: true, current: true, durationSeconds: 400, sections: [] },
  }, 'HIGH', quick);
  assert.deepEqual(obs.map((o) => [o.accountId, o.kind]), [['a', 'NOT_OPENED'], ['b', 'OLDER_VERSION'], ['c', 'QUICK']]);
  // LOW risk has no "quick" threshold by default.
  assert.deepEqual(review.reviewObservations({ c: { opened: true, current: true, durationSeconds: 1 } }, 'LOW', quick), []);
});

/* ============================== end to end ============================== */

test('Review room: sections are recorded with server times; the spec shows the full text on first approval', async () => {
  const start = await call('reviewStart', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(start.review.opened, true);
  assert.deepEqual(start.review.sections, ['summary']);
  assert.equal(start.pages[0].approvedVersion, null);

  const spec = await call('reviewOpen', { issueKey: 'PAY-1', section: 'spec' }, 'rahul');
  assert.equal(spec.content[0].mode, 'full');
  assert.match(spec.content[0].text, /Retries: 5/);
  const ticket = await call('reviewOpen', { issueKey: 'PAY-1', section: 'ticket' }, 'rahul');
  assert.match(ticket.content.text, /Lower the retry limit/);
  assert.deepEqual(ticket.review.sections, ['summary', 'spec', 'ticket']);

  const note = await call('reviewNote', { issueKey: 'PAY-1', note: 'Checked rollback with ops.' }, 'rahul');
  assert.equal(note.review.note, 'Checked rollback with ops.');

  await assert.rejects(() => call('reviewOpen', { issueKey: 'PAY-1', section: 'spec' }, 'meera'), /Open the Review Room first/);
  await assert.rejects(() => call('reviewOpen', { issueKey: 'PAY-1', section: 'nope' }, 'rahul'), /Unknown review section/);
});

test('Default: approving without the Review room is allowed, recorded, and noted as an observation', async () => {
  const v = await approve('PAY-1', 'rahul');
  assert.equal(v.result, true);
  const [receipt] = await receiptsLib.loadAllReceipts();
  assert.equal(receipt.reviews.rahul.opened, false);
  assert.equal(receipt.reviewObservations[0].kind, 'NOT_OPENED');

  // Auditors see the observation, but it is not an exception by itself.
  const { requests } = auditor.parseRequests('id,project\nA,PAY');
  const [answer] = auditor.answerRequests(requests, [receipt]).answers;
  assert.equal(answer.status, 'OK');
  assert.match(answer.receipts[0].observations[0], /without opening the Review Room/);
});

test('A real review travels into the receipt: sections, version match and the note', async () => {
  await call('reviewStart', { issueKey: 'PAY-1' }, 'rahul');
  await call('reviewOpen', { issueKey: 'PAY-1', section: 'spec' }, 'rahul');
  await call('reviewNote', { issueKey: 'PAY-1', note: 'Looks right.' }, 'rahul');
  assert.equal((await approve('PAY-1', 'rahul')).result, true);
  const [receipt] = await receiptsLib.loadAllReceipts();
  assert.equal(receipt.reviews.rahul.opened, true);
  assert.equal(receipt.reviews.rahul.current, true);
  assert.deepEqual(receipt.reviews.rahul.sections, ['summary', 'spec']);
  assert.equal(receipt.reviews.rahul.note, 'Looks right.');
  const overview = await call('getOverview', { issueKey: 'PAY-1' }, 'meera');
  assert.equal(overview.receipt.reviews.rahul.note, 'Looks right.');
});

test('After an approval, the next review shows the spec as a diff against the approved version', async () => {
  await approve('PAY-1', 'rahul');
  fake.site.pages['100'].versions.push({ number: 2, authorId: 'ana', createdAt: '2026-11-25T09:00:00.000Z', body: '<p>Retries: 3</p><p>Backoff: 2s</p>' });
  await call('reviewStart', { issueKey: 'PAY-1' }, 'meera');
  const spec = await call('reviewOpen', { issueKey: 'PAY-1', section: 'spec' }, 'meera');
  assert.equal(spec.content[0].mode, 'diff');
  assert.equal(spec.content[0].approvedVersion, 1);
  assert.equal(spec.content[0].version, 2);
  assert.ok(spec.content[0].lines.some((l) => l.kind === 'added' && /Retries: 3/.test(l.text)));
});

test('Strict mode (bank policy): the Review room must be opened for the CURRENT version', async () => {
  kvs.store.set('config', { ...BASE, requireReviewRoom: true });
  const blocked = await approve('PAY-1', 'rahul');
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /open the Review Room/);

  await call('reviewStart', { issueKey: 'PAY-1' }, 'rahul');
  // The work changes after the review: the old review no longer counts.
  fake.site.issues['PAY-1'].fields.summary = 'Change payment retry limits (v2)';
  const stale = await approve('PAY-1', 'rahul');
  assert.equal(stale.result, false);
  assert.match(stale.errorMessage, /changed since you reviewed it/);

  await call('reviewStart', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal((await approve('PAY-1', 'rahul')).result, true);
});

test('Strict mode never overrides the real rules: an involved person is still blocked for the real reason', async () => {
  kvs.store.set('config', { ...BASE, requireReviewRoom: true });
  await call('reviewStart', { issueKey: 'PAY-1' }, 'priya');
  const v = await approve('PAY-1', 'priya');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /You created this ticket/);
});
