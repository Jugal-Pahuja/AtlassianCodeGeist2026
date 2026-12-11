/**
 * Part B tests (F7–F15): pure rule tests plus end-to-end flows that run the
 * REAL validator, events, scheduled jobs, resolvers and AI actions against
 * the in-memory fake Jira / Confluence / Teamwork Graph.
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

let app; // every exported handler
let policy;
let audit;
let approvers;
let twg;
let receiptsLib;

before(async () => {
  app = {
    ...(await import('../src/validator.js')),
    ...(await import('../src/events.js')),
    ...(await import('../src/scheduled.js')),
    ...(await import('../src/actions.js')),
    defs: (await import('../src/resolvers.js')).handler,
  };
  policy = await import('../src/lib/rules/policy.js');
  audit = await import('../src/lib/record/audit.js');
  approvers = await import('../src/lib/change/approvers.js');
  twg = await import('../src/lib/atlassian/twg.js');
  receiptsLib = await import('../src/lib/record/receipts.js');
});

/* ------------------------------ test site ------------------------------ */

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';
const adfDoc = (...lines) => ({ type: 'doc', version: 1, content: lines.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });
const READY_DESCRIPTION = adfDoc('Lower UPI payment retries from 5 to 3.', 'Rollback plan: revert config flag retry.max.', 'Tested in staging, test results attached.');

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
      components: [],
      ...fields,
    },
  };
}

/**
 * Same story as Part A: priya created PAY-1, dev is assignee, sam edited it,
 * ana edited the linked spec. rahul and meera are independent; "vendor" is a
 * contractor who touched nothing; "sec" is on the security list.
 * PAY-1 mentions "payment" -> risk MEDIUM -> 2 sign-offs by default.
 */
function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['PAY-1'] = issue('PAY-1', '10001', {
    summary: 'Change payment retry limits',
    description: READY_DESCRIPTION,
    creator: user('priya'),
    reporter: user('priya'),
    assignee: user('dev'),
    issuelinks: [{ type: { outward: 'relates to', inward: 'relates to' }, outwardIssue: { key: 'PAY-2' } }],
  });
  s.issues['PAY-2'] = issue('PAY-2', '10002', { creator: user('olga'), reporter: user('olga') });
  s.issues['DOC-1'] = issue('DOC-1', '10003', { summary: 'Update the help text', description: adfDoc('Rollback: revert.'), creator: user('priya'), reporter: user('priya'), issuelinks: [{ type: { outward: 'relates to' }, outwardIssue: { key: 'PAY-2' } }] });
  s.issues['INC-42'] = issue('INC-42', '10042', { summary: 'UPI down', creator: user('ops'), reporter: user('ops') });
  s.changelogs['PAY-1'] = [
    { id: '1', author: user('sam'), created: '2026-11-21T09:00:00.000Z', items: [{ field: 'description', fieldId: 'description' }] },
  ];
  s.remoteLinks['PAY-1'] = [{
    globalId: 'appId=abc&pageId=100',
    application: { type: 'com.atlassian.confluence' },
    object: { url: 'https://site.atlassian.net/wiki/spaces/RISK/pages/100/Payment+retry+policy' },
  }];
  s.pages['100'] = {
    title: 'Payment retry policy',
    versions: [
      { number: 1, authorId: 'priya', createdAt: '2026-11-19T09:00:00.000Z', body: '<p>Retries: 5</p>' },
      { number: 2, authorId: 'ana', createdAt: '2026-11-19T10:00:00.000Z', body: '<p>Retries: 3</p>' },
    ],
  };
  s.assignable = ['priya', 'dev', 'sam', 'rahul', 'meera', 'vendor', 'sec'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
}

function statusEvent(key, by, toStatus = 'Approved', category = 'indeterminate') {
  const i = fake.site.issues[key];
  i.fields.status = { name: toStatus, statusCategory: { key: category } };
  return {
    atlassianId: by,
    eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status } },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready for approval', toString: toStatus }] },
  };
}

const tryApprove = (key, by) => app.validate({ issue: { key, id: fake.site.issues[key].id }, user: { accountId: by } });

/** Validator, then (if allowed) the status-change event that writes the receipt. */
async function approve(key, by) {
  const v = await tryApprove(key, by);
  if (v.result) await app.onIssueUpdated(statusEvent(key, by));
  return v;
}

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return app.defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};

/** Call a Rovo/MCP action the way Forge does: (payload, context). */
const action = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return app[name](payload, { principal: accountId ? { accountId } : undefined });
};

// Code evidence is tested in autopilot.test.js; here it is never required.
const setConfig = (extra) => kvs.set('config', { fastLane: false, requirePromise: false, requireSecondAdmin: false, codeEvidenceMinRisk: 'NEVER', ...extra });
const comments = (key) => fake.site.comments.filter((c) => c.issueKey === key).map((c) => JSON.stringify(c.body));

beforeEach(() => {
  kvs.store.clear();
  fakeGraph.calls.length = 0;
  kvs.store.set('config', { fastLane: false, requirePromise: false, requireSecondAdmin: false, codeEvidenceMinRisk: 'NEVER' });
  seedSite();
});

/* ============================ pure rule tests ============================ */

const config0 = () => ({
  riskAreas: [
    { name: 'Payments', keywords: ['payment', 'upi'], weight: 2 },
    { name: 'Ledger', keywords: ['ledger'], weight: 2 },
    { name: 'Customer data', keywords: ['kyc'], weight: 1 },
  ],
  quorum: { LOW: 1, MEDIUM: 2, HIGH: 2, CRITICAL: 3 },
  incidentLookbackDays: 180,
  protectedPaths: [{ pattern: 'src/payments/crypto/', rule: 'Card encryption', minRisk: 'CRITICAL' }],
  utcOffsetMinutes: 330,
  businessHours: { start: 9, end: 18 },
  breakGlassEnabled: true,
  contractors: ['vendor'],
  seniorLeads: ['lead'],
  securityApprovers: ['sec'],
  complianceApprovers: ['comp'],
});
const ev = (text, extra = {}) => ({ root: { text, labels: [], components: [], linkCount: 0 }, pages: [], issues: [{}], involvement: [], aiChanges: [], ...extra });

test('F12: risk level grows with banking areas, outages and protected code', () => {
  const c = config0();
  assert.equal(policy.scoreRisk(ev('Fix button colour'), c).level, 'LOW');
  const pay = policy.scoreRisk(ev('Change UPI payment retries'), c);
  assert.equal(pay.level, 'MEDIUM');
  assert.equal(pay.needed, 2);
  assert.equal(policy.scoreRisk(ev('payment ledger posting'), c).level, 'HIGH');
  const outages = policy.scoreRisk(ev('payment ledger'), c, { Payments: 3 });
  assert.equal(outages.level, 'CRITICAL');
  assert.ok(outages.reasons.some((r) => /3 incident/.test(r)));
  assert.equal(outages.needed, 3);
  const crypto = policy.scoreRisk(ev('small fix', { aiChanges: [{ files: ['src/payments/crypto/keys.ts'] }] }), c);
  assert.equal(crypto.level, 'CRITICAL');
});

test('F10: pre-check finds missing rollback, links and security review', () => {
  const bare = policy.runPrecheck(ev('Change payment'), { level: 'HIGH' });
  assert.deepEqual(bare.failedRequired.map((x) => x.id).sort(), ['linked-work', 'rollback', 'security']);
  assert.equal(bare.green, false);
  const ready = policy.runPrecheck(ev('Rollback plan: revert. Tested in staging. Security review done.', { root: { text: 'Rollback plan: revert. Tested in staging. Security review done.', labels: [], linkCount: 1 } }), { level: 'HIGH' });
  assert.equal(ready.green, true);
  // Low risk never needs the security item.
  assert.equal(policy.runPrecheck(ev('x'), { level: 'LOW' }).checks.find((x) => x.id === 'security').ok, true);
});

test('F13: freeze windows and monthly freeze days use the bank timezone', () => {
  const c = { ...config0(), freezeWindows: [{ name: 'Month-end', start: '2026-12-31T00:00:00Z', end: '2027-01-01T00:00:00Z' }], freezeMonthDays: [{ name: 'Salary day', days: [1] }] };
  assert.equal(policy.activeFreeze(c, new Date('2026-12-31T10:00:00Z')).name, 'Month-end');
  // 2026-12-31 19:00 UTC is already Jan 1 00:30 in India (+5:30) -> salary day.
  assert.equal(policy.activeFreeze({ ...c, freezeWindows: [] }, new Date('2026-12-31T19:00:00Z')).name, 'Salary day');
  assert.equal(policy.activeFreeze(c, new Date('2026-12-15T10:00:00Z')), null);
});

test('F7: break-glass any time by default, optional out-of-hours only, never for contractors', () => {
  const c = config0();
  const tuesdayNoonIST = new Date('2026-12-01T06:30:00Z');
  const tuesday2amIST = new Date('2026-11-30T20:30:00Z');
  assert.equal(policy.breakGlassAllowed(c, 'dev', tuesdayNoonIST).ok, true);
  assert.equal(policy.breakGlassAllowed({ ...c, breakGlassOutOfHoursOnly: true }, 'dev', tuesdayNoonIST).ok, false);
  assert.equal(policy.breakGlassAllowed({ ...c, breakGlassOutOfHoursOnly: true }, 'dev', tuesday2amIST).ok, true);
  assert.equal(policy.breakGlassAllowed(c, 'vendor', tuesday2amIST).ok, false);
  assert.equal(policy.breakGlassAllowed({ ...c, breakGlassEnabled: false }, 'dev').ok, false);
  assert.equal(policy.validateBreakGlassRequest({ reason: 'too short' }).ok, false);
  assert.equal(policy.validateBreakGlassRequest({ reason: '', incidentKey: 'inc-42' }).incidentKey, 'INC-42');
  assert.equal(policy.validateBreakGlassRequest({ incidentKey: 'not a key' }).ok, false);
});

test('F12/F14: quorum needs the right people, not just enough people', () => {
  const c = config0();
  const critical = { level: 'CRITICAL', needed: 3 };
  const q1 = policy.quorumStatus([{ accountId: 'a' }, { accountId: 'b' }, { accountId: 'c' }], critical, c, false);
  assert.equal(q1.complete, false);
  assert.ok(q1.missing.some((m) => /Security/.test(m)) && q1.missing.some((m) => /Compliance/.test(m)));
  assert.equal(policy.quorumStatus([{ accountId: 'a' }, { accountId: 'sec' }, { accountId: 'comp' }], critical, c, false).complete, true);
  const medium = { level: 'MEDIUM', needed: 2 };
  assert.equal(policy.quorumStatus([{ accountId: 'a' }, { accountId: 'b' }], medium, c, true).complete, false, 'contractor work needs a senior lead');
  assert.equal(policy.quorumStatus([{ accountId: 'a' }, { accountId: 'lead' }], medium, c, true).complete, true);
});

test('F11: approver ranking prefers project knowledge and free time, avoids buddies', () => {
  const ranked = approvers.rankCandidates([
    { accountId: 'busy', displayName: 'busy', familiarity: 5, openWork: 15, ring: false },
    { accountId: 'expert', displayName: 'expert', familiarity: 6, openWork: 2, ring: false },
    { accountId: 'buddy', displayName: 'buddy', familiarity: 9, openWork: 0, ring: true },
    { accountId: 'new', displayName: 'new', familiarity: 0, openWork: 0, ring: false },
  ]);
  assert.deepEqual(ranked.map((r) => r.accountId), ['expert', 'buddy', 'new', 'busy']);
});

test('F9: scorecard, quarter filter and receipt search', () => {
  const r = (seq, at, extra = {}) => ({ seq, approvedAt: at, approverId: 'rahul', signoffs: ['rahul'], issueKey: `LOAN-${seq}`, summary: 'Loan calculator rounding', evidence: { involved: ['priya'], pages: [] }, ...extra });
  const list = [r(1, '2026-08-01T00:00:00Z', { risk: { level: 'HIGH' } }), r(2, '2026-11-01T00:00:00Z', { kind: 'BREAK_GLASS' })];
  // Make it a valid chain so the scorecard reports "intact".
  let prev = 'GENESIS';
  for (const x of list) { x.prevHash = prev; x.hash = receiptsLib.computeReceiptHash(x); prev = x.hash; }
  const log = [{ at: '2026-11-01T00:00:00Z', reviewedAt: null }];
  const q3 = audit.buildScorecard(list, log, '2026-Q3');
  assert.equal(q3.period, '2026 Q3');
  assert.match(q3.headline, /^1 releases \| 100% two-person checked \| 0 emergency/);
  assert.equal(q3.green, true);
  const q4 = audit.buildScorecard(list, log, '2026-Q4');
  assert.equal(q4.green, false, 'unreviewed override is red');
  const found = audit.searchReceipts(list, { text: 'loan calculator', from: '2026-07-01', to: '2026-09-30' });
  assert.equal(found.length, 1);
  assert.equal(found[0].differentPeople, true);
  assert.match(audit.auditPageBody(q3), /Green/);
});

test('F15: Teamwork Graph status object is well-formed', () => {
  const o = twg.buildStatusObject('PAY-1', { state: 'DRIFT', receiptSeq: 4, drift: [{ summary: 'spec edited' }] }, 'https://bank.atlassian.net', new Date('2026-12-01T00:00:00Z'));
  assert.equal(o.id, 'vaultgate-status-PAY-1');
  assert.equal(o.url, 'https://bank.atlassian.net/browse/PAY-1');
  assert.match(o.displayName, /Changed after approval/);
  assert.match(o['atlassian:document'].content.text, /receipt #4.*spec edited/);
  assert.equal(o.permissions[0].accessControls[0].principals[0].type, 'ATLASSIAN_WORKSPACE');
});

/* ============================ end-to-end flows ============================ */

test('F10 e2e: missing rollback plan blocks approval with the fix; adding it unblocks', async () => {
  fake.site.issues['PAY-1'].fields.description = adfDoc('Lower payment retries.');
  const v = await tryApprove('PAY-1', 'rahul');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /pre-check/i);
  assert.match(v.errorMessage, /Rollback plan/);
  fake.site.issues['PAY-1'].fields.description = READY_DESCRIPTION;
  const v2 = await tryApprove('PAY-1', 'rahul');
  assert.doesNotMatch(v2.errorMessage || '', /pre-check/i);
});

test('F12 e2e: MEDIUM risk needs two independent sign-offs; receipt lists both', async () => {
  const first = await approve('PAY-1', 'rahul');
  assert.equal(first.result, false);
  assert.match(first.errorMessage, /recorded your independent sign-off \(1 so far\).*risk MEDIUM/s);
  // Panel shows progress 1 of 2.
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'meera');
  assert.equal(o.risk.level, 'MEDIUM');
  assert.equal(o.signoffs.length, 1);
  assert.equal(o.viewerDecision.allowed, true, 'meera would complete the quorum');
  // Second independent person completes it.
  const second = await approve('PAY-1', 'meera');
  assert.equal(second.result, true);
  const [receipt] = await receiptsLib.getReceiptsForIssue('PAY-1');
  assert.deepEqual(receipt.signoffs.sort(), ['meera', 'rahul']);
  assert.equal(receipt.risk.level, 'MEDIUM');
  assert.equal(receipt.kind, 'NORMAL');
  assert.equal(await kvs.get('signoffs:PAY-1'), undefined, 'sign-offs cleared after receipt');
  assert.equal((await receiptsLib.verifyChain()).ok, true);
  // Same person twice does not count twice.
  await approve('DOC-1', 'rahul');
});

test('F12 e2e: sign-offs reset when the ticket content changes', async () => {
  await approve('PAY-1', 'rahul');
  fake.site.issues['PAY-1'].fields.summary = 'Change payment retry limits to 2';
  const v = await approve('PAY-1', 'meera');
  assert.equal(v.result, false, 'rahul signed a different version, so meera is only 1 of 2');
  assert.match(v.errorMessage, /1 so far/);
});

test('F12 e2e: JSM outage history raises risk to CRITICAL, needing security + compliance', async () => {
  await setConfig({ incidentProjectKey: 'INC', securityApprovers: ['sec'], complianceApprovers: ['meera'] });
  fake.site.issues['PAY-1'].fields.description = adfDoc('Payment ledger posting change.', 'Rollback plan: revert.', 'Security review done.');
  fake.site.counts['project = "INC"'] = 3;
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(o.risk.level, 'CRITICAL');
  assert.ok(o.risk.reasons.some((r) => /3 incident/.test(r)));
  assert.equal((await approve('PAY-1', 'rahul')).result, false);
  assert.equal((await approve('PAY-1', 'sec')).result, false);
  assert.equal((await approve('PAY-1', 'meera')).result, true);
});

test('F14 e2e: contractors cannot approve; contractor work on payments needs a senior lead', async () => {
  await setConfig({ contractors: ['vendor', 'sam'], seniorLeads: ['meera'] });
  // Contractor work raises risk to HIGH, so the security review note is needed too.
  fake.site.issues['PAY-1'].fields.labels = ['security-reviewed'];
  const v = await tryApprove('PAY-1', 'vendor');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /contractor/i);
  // sam (a contractor) edited PAY-1, which touches payments.
  await approve('PAY-1', 'rahul');
  const x = await approve('PAY-1', 'sec');
  assert.equal(x.result, false);
  assert.match(x.errorMessage, /senior full-time lead/);
  assert.equal((await approve('PAY-1', 'meera')).result, true);
  // Asking a contractor to approve is refused on the server.
  await assert.rejects(call('requestApproval', { issueKey: 'DOC-1', accountId: 'vendor' }, 'priya'), /contractor/);
});

test('F13 e2e: freeze blocks and queues; hourly job unlocks when it ends', async () => {
  const now = Date.now();
  await setConfig({ freezeWindows: [{ name: 'Salary day', start: new Date(now - 3600e3).toISOString(), end: new Date(now + 3600e3).toISOString() }] });
  const v = await tryApprove('PAY-1', 'rahul');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /frozen \(Salary day/);
  assert.deepEqual((await kvs.get('freeze-queue'))['PAY-1'].people, ['rahul']);
  await app.unfreeze();
  assert.equal(comments('PAY-1').length, 0, 'still frozen: no notice');
  await setConfig({ freezeWindows: [{ name: 'Salary day', start: new Date(now - 7200e3).toISOString(), end: new Date(now - 60e3).toISOString() }] });
  await app.unfreeze();
  assert.match(comments('PAY-1')[0], /freeze has ended/);
  assert.match(comments('PAY-1')[0], /"rahul"/);
  assert.equal(await kvs.get('freeze-queue'), undefined);
});

test('F7 e2e: break-glass lets an involved engineer ship, marked TEMPORARY with a 24h review ticket', async () => {
  // priya created PAY-1 so she is normally blocked.
  assert.equal((await tryApprove('PAY-1', 'priya')).result, false);
  await assert.rejects(call('breakGlass', { issueKey: 'PAY-1', reason: 'urgent' }, 'priya'), /20 characters/);
  const res = await call('breakGlass', { issueKey: 'PAY-1', reason: 'UPI payments failing for all customers since 02:10', incidentKey: 'INC-42' }, 'priya');
  assert.equal(res.ok, true);
  const review = fake.site.created[0];
  assert.equal(review.key, res.reviewKey);
  assert.match(review.fields.summary, /Break-glass review: PAY-1/);
  assert.ok(review.fields.duedate, 'has a deadline');
  assert.deepEqual(review.fields.labels, ['vaultgate-break-glass']);
  assert.equal(fake.site.links.length, 2, 'linked to review ticket and incident');
  assert.match(comments('PAY-1')[0], /break-glass activated/);
  // Only priya gets through, and only via the token.
  assert.equal((await tryApprove('PAY-1', 'dev')).result, false);
  assert.equal((await approve('PAY-1', 'priya')).result, true);
  const [receipt] = await receiptsLib.getReceiptsForIssue('PAY-1');
  assert.equal(receipt.kind, 'BREAK_GLASS');
  assert.equal(receipt.breakGlass.reviewKey, res.reviewKey);
  assert.equal((await kvs.get('state:PAY-1')).state, 'TEMPORARY');
  assert.equal(fake.site.properties['PAY-1:vaultgate'].state, 'TEMPORARY');
  assert.match(comments('PAY-1').at(-1), /EMERGENCY OVERRIDE/);
  assert.equal(await kvs.get('breakglass:PAY-1'), undefined, 'token used up');
  const [entry] = await kvs.get('breakglass-log');
  assert.equal(entry.used, true);
  // Daily sweep: review not done yet and not overdue -> nothing.
  await app.sweep();
  assert.equal((await kvs.get('state:PAY-1')).state, 'TEMPORARY');
  // Review ticket done -> release becomes CLEARED.
  fake.site.issues[res.reviewKey].fields.status = { name: 'Done', statusCategory: { key: 'done' } };
  await app.sweep();
  assert.equal((await kvs.get('state:PAY-1')).state, 'CLEARED');
  assert.ok((await kvs.get('breakglass-log'))[0].reviewedAt);
});

test('F7 e2e: overdue review escalates once; contractors and bad incidents refused; duedate fallback', async () => {
  fake.site.rejectDuedate = true; // project has no due date field on its screen
  await call('breakGlass', { issueKey: 'PAY-1', reason: 'Card payments down, hotfix needed right now' }, 'dev');
  assert.equal(fake.site.created.length, 1, 'created without duedate after retry');
  const log = await kvs.get('breakglass-log');
  log[0].deadline = new Date(Date.now() - 1000).toISOString();
  await kvs.set('breakglass-log', log);
  await app.followUpBreakGlass();
  await app.followUpBreakGlass();
  assert.equal(comments(log[0].reviewKey).filter((c) => /OVERDUE/.test(c)).length, 1);
  await setConfig({ contractors: ['vendor'] });
  await assert.rejects(call('breakGlass', { issueKey: 'DOC-1', reason: 'Some long enough reason for this test' }, 'vendor'), /Contractors/);
  fake.site.viewers = new Set(['priya']); // dev cannot see INC-42
  await assert.rejects(call('breakGlass', { issueKey: 'DOC-1', incidentKey: 'INC-42' }, 'dev'), /permission/);
});

test('F8 e2e: AI assistant tools — rules first, AI requester becomes an author, clearance YES/NO', async () => {
  const rules = await action('getBankRules', { filePaths: 'src/payments/crypto/keys.ts, README.md' }, 'rahul');
  assert.equal(rules.ok, true);
  assert.ok(rules.generalRules.some((r) => /ASKED AN AI/.test(r)));
  assert.match(rules.rulesForYourFiles[0], /src\/payments\/crypto\//);

  // Before: rahul is independent.
  let check = await action('checkRelease', { issueKey: 'pay-1' }, 'rahul');
  assert.equal(check.clearedToShip, 'NO');
  assert.equal(check.canYouApprove.eligible, true, 'independent: may sign off (1 of 2)');

  // rahul asks Claude Code to write code for PAY-1 -> now an author.
  const reg = await action('registerAiChange', { issueKey: 'PAY-1', tool: 'Claude Code', files: 'src/payments/retry.ts' }, 'rahul');
  assert.match(reg.recorded, /recorded as an author of PAY-1/);
  const blocked = await tryApprove('PAY-1', 'rahul');
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /asked an AI assistant \(Claude Code\)/);
  // The requester comes from context, never from inputs.
  assert.equal((await action('registerAiChange', { issueKey: 'PAY-1' }, null)).ok, false);

  // Approve with two other independent people, then the answer is YES with the receipt.
  await approve('PAY-1', 'meera');
  await approve('PAY-1', 'sec');
  check = await action('checkRelease', { context: { jira: { issueKey: 'PAY-1' } } }, 'meera');
  assert.equal(check.clearedToShip, 'YES');
  assert.equal(check.receipt.number, 1);
  const [receipt] = await receiptsLib.getReceiptsForIssue('PAY-1');
  assert.equal(receipt.aiChanges[0].requestedBy, 'rahul');

  // Safety: bad key and no permission come back as readable errors.
  assert.match((await action('checkRelease', { issueKey: 'nonsense' }, 'rahul')).error, /issue key/);
  fake.site.viewers = new Set(['priya']);
  assert.equal((await action('checkRelease', { issueKey: 'PAY-1' }, 'rahul')).ok, false);
});

test('F11 e2e: approver finder ranks by familiarity and workload, writes a handover note', async () => {
  fake.site.counts['(assignee = "meera" OR'] = 8; // meera knows PAY well
  fake.site.counts['assignee = "rahul" AND statusCategory'] = 14; // rahul is busy
  const res = await action('findApproversAction', { issueKey: 'PAY-1' }, 'priya');
  assert.equal(res.ok, true);
  assert.equal(res.candidates[0].accountId, 'meera');
  assert.ok(!res.candidates.some((c) => ['priya', 'dev', 'sam'].includes(c.accountId)), 'involved people excluded');
  assert.match(res.candidates[0].why, /worked on 8 PAY issue/);
  assert.match(res.handoverNote, /Risk: MEDIUM/);
  assert.match(res.handoverNote, /"Payment retry policy" v2/);
  assert.equal(res.fastLane, true);
});

test('F11 e2e: Fast Lane pings the best approver once when the pre-check turns green', async () => {
  await setConfig({ fastLane: true });
  fake.site.counts['(assignee = "rahul" OR'] = 5;
  const edit = { atlassianId: 'dev', issue: { id: '10001', key: 'PAY-1', fields: { status: fake.site.issues['PAY-1'].fields.status } }, changelog: { id: 'e1', items: [{ field: 'description' }] } };
  await app.onIssueUpdated(edit);
  await app.onIssueUpdated({ ...edit, changelog: { id: 'e2', items: [{ field: 'description' }] } });
  const pings = comments('PAY-1').filter((c) => /Fast Lane/.test(c));
  assert.equal(pings.length, 1);
  assert.match(pings[0], /"rahul"/);
  assert.match(pings[0], /Rollback|Pre-check/);
  // Not green -> no ping.
  fake.site.issues['DOC-1'].fields.description = adfDoc('no plan');
  await app.onIssueUpdated({ ...edit, issue: { id: '10003', key: 'DOC-1', fields: {} }, changelog: { id: 'e3', items: [{ field: 'summary' }] } });
  assert.equal(comments('DOC-1').length, 0);
});

test('F9 e2e: Audit Room scorecard, Confluence page + downloadable pack, admin-only Rovo answers', async () => {
  await approve('PAY-1', 'rahul');
  await approve('PAY-1', 'meera');
  await assert.rejects(call('getAudit', {}, 'rahul'), /administrators/);
  const a = await call('getAudit', {}, 'admin');
  assert.match(a.scorecard.headline, /1 releases \| 100% two-person checked/);
  const pack = JSON.parse(a.pack);
  assert.equal(pack.receipts.length, 1);
  await assert.rejects(call('publishAudit', {}, 'admin'), /space key/);
  await setConfig({ auditSpaceKey: 'AUD' });
  const pub = await call('publishAudit', {}, 'admin');
  assert.equal(pub.attached, true);
  assert.match(pub.url, /\/spaces\/AUD\/pages\//);
  assert.match(fake.site.confluencePages[pub.pageId].body.value, /VaultGate|two-person/);
  assert.equal(fake.site.attachments[0].name, 'vaultgate-audit-pack.json');
  const again = await call('publishAudit', {}, 'admin');
  assert.equal(again.pageId, pub.pageId, 'second publish updates the same page');
  assert.equal(fake.site.confluencePages[pub.pageId].version, 2);

  assert.equal((await action('auditSummary', {}, 'rahul')).ok, false);
  const sum = await action('auditSummary', { period: '' }, 'admin');
  assert.equal(sum.green, true);
  const found = await action('searchReceiptsAction', { text: 'payment retry' }, 'admin');
  assert.equal(found.count, 1);
  assert.equal(found.allDifferentPeople, true);
});

test('F9: offline verifier script accepts a real pack and catches tampering', async () => {
  await approve('PAY-1', 'rahul');
  await approve('PAY-1', 'meera');
  await approve('DOC-1', 'rahul');
  const { pack } = await call('getAudit', {}, 'admin');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'vg-'));
  const good = join(dir, 'good.json');
  writeFileSync(good, pack);
  const ok = spawnSync(process.execPath, ['tools/verify-audit-pack.mjs', good], { encoding: 'utf8' });
  assert.match(ok.stdout, /CHAIN INTACT: 2 receipts/);
  const bad = JSON.parse(pack);
  bad.receipts[0].approverId = 'someone-else';
  writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));
  const fail = spawnSync(process.execPath, ['tools/verify-audit-pack.mjs', join(dir, 'bad.json')], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /receipt #1 .* was altered/);
});

test('F15 e2e: connecting publishes all statuses; later changes publish live; disconnect stops', async () => {
  await approve('PAY-1', 'rahul');
  await approve('PAY-1', 'meera');
  assert.equal(fakeGraph.calls.length, 0, 'not connected yet: nothing sent');
  await twg.onConnectionChange({ action: 'CREATED', connectionId: 'conn-1' });
  assert.equal(fakeGraph.calls[0].connectionId, 'conn-1');
  assert.equal(fakeGraph.calls[0].objects[0].id, 'vaultgate-status-PAY-1');
  assert.match(fakeGraph.calls[0].objects[0].displayName, /Cleared/);
  // A drift now publishes immediately.
  await app.onIssueUpdated({ atlassianId: 'sam', issue: { id: '10001', key: 'PAY-1', fields: {} }, changelog: { id: 'd1', items: [{ field: 'description' }] } });
  assert.match(fakeGraph.calls.at(-1).objects[0].displayName, /Changed after approval/);
  const admin = await call('getAdmin', {}, 'admin');
  assert.equal(admin.twg.connected, true);
  await twg.onConnectionChange({ action: 'DELETED', connectionId: 'conn-1' });
  const before = fakeGraph.calls.length;
  await approve('DOC-1', 'rahul');
  assert.equal(fakeGraph.calls.length, before);
});

test('Panel: overview carries Part B data and break-glass availability', async () => {
  await kvs.set('ai-changes:PAY-1', [{ requestedBy: 'sam', tool: 'Cursor', files: [], at: T0 }]);
  const o = await call('getOverview', { issueKey: 'PAY-1' }, 'priya');
  assert.equal(o.viewerDecision.reason, 'SOD');
  assert.equal(o.breakGlassAvailable.ok, true);
  assert.equal(o.precheck.green, true);
  assert.equal(o.aiChanges[0].tool, 'Cursor');
  assert.ok(o.suggestions.length > 0 && o.suggestions[0].why);
  assert.ok(o.handover.includes('PAY-1'));
});
