/**
 * Part C/D tests (F16–F19, F21–F24, F26–F29): pure rule tests plus
 * end-to-end flows that run the REAL validator, events, resolvers, actions
 * and scheduled jobs against the in-memory fake Jira / Confluence.
 *
 * F20 (power combos) and F25 (boss pressure) are deliberately NOT built
 * (NOT_NOW.txt) — the last tests make sure they never sneak in.
 *
 * Run with:  npm test
 */
import { test, mock, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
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

let app;
let lib;

before(async () => {
  app = {
    ...(await import('../src/validator.js')),
    ...(await import('../src/events.js')),
    ...(await import('../src/scheduled.js')),
    ...(await import('../src/actions.js')),
    defs: (await import('../src/resolvers.js')).handler,
  };
  lib = {
    replay: await import('../src/lib/reports/replay.js'),
    shipcheck: await import('../src/lib/change/shipcheck.js'),
    packs: await import('../src/lib/record/packs.js'),
    governance: await import('../src/lib/record/governance.js'),
    access: await import('../src/lib/atlassian/access.js'),
    trace: await import('../src/lib/reports/trace.js'),
    board: await import('../src/lib/reports/board.js'),
    audit: await import('../src/lib/record/audit.js'),
    receipts: await import('../src/lib/record/receipts.js'),
    config: await import('../src/lib/rules/config.js'),
  };
});

/* ------------------------------ test site ------------------------------ */

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const T0 = '2026-11-20T09:00:00.000Z';
const adfDoc = (...lines) => ({ type: 'doc', version: 1, content: lines.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });
const READY = adfDoc('Lower UPI payment retries from 5 to 3.', 'Rollback plan: revert config flag retry.max.', 'Tested in staging, test results attached.');
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OTHER_SHA = 'ffffeeee11112222333344445555666677778888';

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

function seedSite() {
  fake = createSite();
  const s = fake.site;
  s.issues['PAY-1'] = issue('PAY-1', '10001', {
    summary: 'Change payment retry limits',
    description: READY,
    creator: user('priya'),
    reporter: user('priya'),
    assignee: user('dev'),
    labels: ['upi'],
    issuelinks: [{ type: { outward: 'relates to' }, outwardIssue: { key: 'PAY-2' } }],
  });
  s.issues['PAY-2'] = issue('PAY-2', '10002', { creator: user('olga'), reporter: user('olga') });
  s.issues['INC-7'] = issue('INC-7', '10007', {
    summary: 'UPI payment retries failing for customers',
    issuetype: { name: 'Incident' },
    labels: ['upi'],
    created: new Date().toISOString(),
    creator: user('ops'),
    reporter: user('ops'),
  });
  s.assignable = ['priya', 'dev', 'rahul', 'meera'].map((id) => ({ ...user(id), displayName: id, active: true }));
  s.admins.add('admin');
  s.admins.add('admin2');
  for (const id of ['priya', 'dev', 'rahul', 'meera', 'admin', 'admin2', 'olga', 'ops']) s.users[id] = { ...user(id), active: true, displayName: id };
  s.users.bot = { accountId: 'bot', accountType: 'app', active: true, displayName: 'Rovo Dev agent' };
}

function statusEvent(key, by, toStatus = 'Approved') {
  const i = fake.site.issues[key];
  i.fields.status = { name: toStatus, statusCategory: { key: 'indeterminate' } };
  return {
    atlassianId: by,
    eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status } },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready for approval', toString: toStatus }] },
  };
}

const tryApprove = (key, by) => app.validate({ issue: { key, id: fake.site.issues[key].id }, user: { accountId: by } });
async function approve(key, by) {
  const v = await tryApprove(key, by);
  if (v.result) await app.onIssueUpdated(statusEvent(key, by));
  return v;
}

const call = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return app.defs[name]({ payload, context: { accountId, extension: { issue: { key: payload?.issueKey } } } });
};
const action = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return app[name](payload, { principal: accountId ? { accountId } : undefined });
};

// Quorum 1 and no extra gates, so each test switches on only what it checks.
// Code evidence is tested in autopilot.test.js; here it is never required.
const BASE = { fastLane: false, requirePromise: false, requireSecondAdmin: false, codeEvidenceMinRisk: 'NEVER', quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 } };
const setConfig = (extra) => kvs.set('config', { ...BASE, ...extra });
const comments = (key) => fake.site.comments.filter((c) => c.issueKey === key).map((c) => JSON.stringify(c.body));

beforeEach(() => {
  kvs.store.clear();
  fakeGraph.calls.length = 0;
  kvs.store.set('config', BASE);
  seedSite();
});

/* ============================ F16 replay scan ============================ */

test('F16 pure: replay finds who approved and flags self-approval', () => {
  const changelog = [
    { author: user('dev'), created: '2026-11-01T09:00:00.000Z', items: [{ field: 'status', fieldId: 'status', toString: 'Ready' }] },
    { author: user('priya'), created: '2026-11-01T09:00:05.000Z', items: [{ field: 'status', fieldId: 'status', toString: 'Done' }] },
  ];
  const approval = lib.replay.findApproval(changelog);
  assert.equal(approval.approverId, 'priya');
  const s = lib.replay.summarise([{ selfApproved: true, docsEditedAfter: 0 }, { selfApproved: false, docsEditedAfter: 2 }, { selfApproved: false, docsEditedAfter: 0 }]);
  assert.equal(s.wouldHaveBlocked, 2);
  assert.match(s.headline, /2 of 3 releases would have been blocked/);
});

test('F16 e2e: replay scan over done tickets says how many would have been blocked', async () => {
  fake.site.issues['PAY-1'].fields.status = { name: 'Done', statusCategory: { key: 'done' } };
  fake.site.changelogs['PAY-1'] = [{ id: '9', author: user('priya'), created: '2026-11-22T09:00:00.000Z', items: [{ field: 'status', fieldId: 'status', toString: 'Done' }] }];
  fake.site.searchResults['statusCategory = Done'] = ['PAY-1'];
  await call('replayStart', {}, 'admin');
  const r = await call('replayStep', {}, 'admin');
  assert.equal(r.done, true);
  assert.equal(r.summary.wouldHaveBlocked, 1);
  assert.equal(r.items[0].selfApproved, true, 'priya created PAY-1 and approved it herself');
});

test('F16 watch-only: a blocked approval is allowed but recorded as "would have blocked"', async () => {
  await setConfig({ watchOnly: true });
  const v = await approve('PAY-1', 'priya'); // priya created it -> normally blocked
  assert.equal(v.result, true);
  const log = await kvs.get('block-log');
  assert.equal(log.length, 1);
  assert.equal(log[0].watchOnly, true);
  const receipt = (await lib.receipts.getReceiptsForIssue('PAY-1'))[0];
  assert.equal(receipt.watchOnlyBlock.reason, 'SOD');
});

/* ============================ F17 guard the guard ============================ */

test('F17: a settings change needs a DIFFERENT admin and lands in the receipt chain', async () => {
  await setConfig({ requireSecondAdmin: true });
  const res = await call('saveSettings', { depth: 3 }, 'admin');
  assert.equal(res.applied, false);
  assert.notEqual((await kvs.get('config')).depth, 3, 'not applied yet');
  await assert.rejects(call('approveSettings', { id: res.proposal.id }, 'admin'), /different/i);
  const ok = await call('approveSettings', { id: res.proposal.id }, 'admin2');
  assert.equal(ok.applied, true);
  assert.equal((await kvs.get('config')).depth, 3);
  const all = await lib.receipts.loadAllReceipts();
  const cfg = all.find((r) => r.kind === 'CONFIG_CHANGE');
  assert.ok(cfg, 'settings change is a receipt');
  assert.equal(cfg.ownerId, 'admin');
  assert.equal(cfg.approverId, 'admin2');
  const admin = await call('getAdmin', {}, 'admin');
  assert.equal(admin.verification.ok, true, 'chain still verifies');
});

test('F17: non-admins cannot propose or approve settings', async () => {
  await assert.rejects(call('saveSettings', { depth: 2 }, 'rahul'), /administrators/);
  await assert.rejects(call('approveSettings', { id: 'x' }, 'rahul'), /administrators/);
});

/* ======================= F18 rule packs + radar ======================= */

test('F18 pure: PCI-DSS pack tightens quorum and tags only payment receipts', () => {
  const base = { quorum: { LOW: 1, MEDIUM: 1, HIGH: 2, CRITICAL: 3 }, riskAreas: [{ name: 'Payments', keywords: ['payment'], weight: 2 }], protectedPaths: [], activePacks: [] };
  const next = lib.packs.applyPack(base, 'PCI-DSS');
  assert.equal(next.quorum.MEDIUM, 2);
  assert.deepEqual(next.activePacks, ['PCI-DSS']);
  assert.ok(next.protectedPaths.some((p) => p.pattern === 'src/payments/crypto/'));
  const payTags = lib.packs.ruleTagsFor({ risk: { reasons: ['Touches Payments (+2)'] } }, ['PCI-DSS']);
  assert.ok(payTags.includes('PCI-DSS 6.4 separation of duties'));
  const otherTags = lib.packs.ruleTagsFor({ risk: { reasons: [] } }, ['PCI-DSS']);
  assert.deepEqual(otherTags, ['VaultGate SoD-1 two-person rule']);
  assert.throws(() => lib.packs.applyPack(base, 'NOPE'), /Unknown/);
});

test('F18 e2e: switching on a pack is a proposal; watched rule page edit raises a radar alert', async () => {
  await setConfig({ requireSecondAdmin: true, rulePageIds: ['100'] });
  const res = await call('setPack', { packId: 'SOX', on: true }, 'admin');
  assert.equal(res.applied, false);
  await call('approveSettings', { id: res.proposal.id }, 'admin2');
  assert.deepEqual((await kvs.get('config')).activePacks, ['SOX']);

  fake.site.pages['100'] = { title: 'Card data rule', versions: [{ number: 1, authorId: 'risk', createdAt: T0, body: '<p>a</p>' }, { number: 2, authorId: 'risk', createdAt: T0, body: '<p>b</p>' }] };
  await app.onPageUpdated({ content: { id: '100', version: { number: 2 } }, atlassianId: 'risk' });
  const admin = await call('getAdmin', {}, 'admin');
  assert.equal(admin.radar.alerts.length, 1);
  assert.equal(admin.radar.alerts[0].status, 'NEW');
});

test('F18 e2e: Rovo drafts tasks, nothing is created until an admin approves', async () => {
  fake.site.searchResults['card storage'] = ['PAY-1'];
  const found = await action('findAffectedReleasesAction', { keywords: 'card storage, encryption' }, 'rahul');
  assert.equal(found.ok, true);
  assert.equal(found.releases[0].issueKey, 'PAY-1');
  const d = await action('draftRuleTasksAction', { title: 'PCI card storage', todos: '- Encrypt card numbers\n- Rotate keys', projectKey: 'PAY', issueKeys: 'PAY-1' }, 'rahul');
  assert.equal(d.ok, true);
  assert.equal(fake.site.created.length, 0, 'draft only');
  await assert.rejects(call('approveDraft', { id: d.draftId }, 'rahul'), /administrators/);
  const done = await call('approveDraft', { id: d.draftId }, 'admin');
  assert.equal(done.created.length, 2);
  assert.ok(fake.site.created.every((c) => c.fields.labels.includes('vaultgate-rule-change')));
  assert.ok(fake.site.links.length >= 2, 'linked to the affected release');
});

/* ========================= F19 approved = shipped ========================= */

test('F19 pure: commit ids are compared safely', () => {
  assert.equal(lib.shipcheck.sameCommit(SHA, SHA.slice(0, 10)), true);
  assert.equal(lib.shipcheck.sameCommit(SHA, OTHER_SHA), false);
  assert.equal(lib.shipcheck.commitFromText('Commit: a1b2c3d4e5f6'), 'a1b2c3d4e5f6');
  assert.throws(() => lib.shipcheck.cleanSha('not-a-sha'), /commit/i);
});

test('F19 e2e: approved commit is frozen in the receipt; matching deploy = SHIPPED', async () => {
  const reg = await action('registerCommitAction', { issueKey: 'PAY-1', commitId: SHA }, 'dev');
  assert.equal(reg.ok, true);
  await approve('PAY-1', 'rahul');
  const receipt = (await lib.receipts.getReceiptsForIssue('PAY-1'))[0];
  assert.equal(receipt.approvedCommit, SHA);
  const dep = await action('reportDeploymentAction', { issueKey: 'PAY-1', commitId: SHA, environment: 'production' }, 'ci');
  assert.equal(dep.verdict, 'MATCH');
  assert.equal((await kvs.get('state:PAY-1')).state, 'SHIPPED');
});

test('F19 e2e: deploying different code than approved raises a red flag', async () => {
  await action('registerCommitAction', { issueKey: 'PAY-1', commitId: SHA }, 'dev');
  await approve('PAY-1', 'rahul');
  const dep = await action('reportDeploymentAction', { issueKey: 'PAY-1', commitId: OTHER_SHA }, 'ci');
  assert.equal(dep.verdict, 'MISMATCH');
  assert.equal((await kvs.get('state:PAY-1')).state, 'MISMATCH');
  assert.ok(comments('PAY-1').some((c) => /NOT what was approved/.test(c)));
  const none = await action('reportDeploymentAction', { issueKey: 'PAY-2', commitId: OTHER_SHA }, 'ci');
  assert.equal(none.verdict, 'NO_APPROVAL');
});

/* =========================== F21 access cleanup =========================== */

test('F21 pure: deactivated or idle people are flagged', () => {
  assert.match(lib.access.accessFinding({ active: false }, 5, 60), /deactivated/);
  assert.match(lib.access.accessFinding({ active: true }, 0, 60), /60\+ days/);
  assert.equal(lib.access.accessFinding({ active: true }, 3, 60), null);
});

test('F21 e2e: scan finds a leaver and an idle approver; removal runs as the admin', async () => {
  fake.site.roles = { 10002: { name: 'Approvers', members: ['rahul', 'olga', 'meera', 'bot'] } };
  fake.site.users.olga.active = false;
  fake.site.counts['"meera"'] = 0;
  fake.site.counts['"rahul"'] = 4;
  const scan = await call('accessScan', { projectKey: 'PAY' }, 'admin');
  const flagged = scan.findings.map((f) => f.accountId).sort();
  assert.deepEqual(flagged, ['meera', 'olga'], 'bot apps are not people; rahul is active');
  await assert.rejects(call('accessRemove', { projectKey: 'PAY', roleId: '10002', accountId: 'olga' }, 'rahul'), /administrators/);
  await call('accessRemove', { projectKey: 'PAY', roleId: '10002', accountId: 'olga' }, 'admin');
  assert.equal(fake.site.roleRemovals[0].asUser, true);
  assert.ok(!fake.site.roles[10002].members.includes('olga'));
  assert.equal((await kvs.get('access-log'))[0].removedBy, 'admin');
});

/* ========================= F22 incident trace-back ========================= */

test('F22 e2e: an incident ticket shows the recent release that touched the same system', async () => {
  await approve('PAY-1', 'rahul');
  fake.site.issues['INC-7'].fields.created = new Date(Date.now() + 60000).toISOString(); // outage after the release
  const view = await call('getOverview', { issueKey: 'INC-7' }, 'ops');
  assert.equal(view.mode, 'incident');
  assert.equal(view.trace[0].issueKey, 'PAY-1');
  assert.deepEqual(view.trace[0].approvers, ['rahul']);
  const att = await call('attachTrace', { issueKey: 'INC-7' }, 'ops');
  assert.equal(att.attached, true);
  assert.ok(comments('INC-7').some((c) => /incident trace-back/.test(c) && /PAY-1/.test(c)));
  const release = await call('getOverview', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(release.mode, 'release', 'normal tickets keep the release view');
});

/* =========================== F23 approver promise =========================== */

test('F23 e2e: high-risk approval needs the signed promise; it lands in the receipt', async () => {
  fake.site.issues['PAY-1'].fields.labels.push('security-reviewed');
  await setConfig({ requirePromise: true, riskAreas: [{ name: 'Payments', keywords: ['payment', 'upi'], weight: 4 }] });
  const blocked = await tryApprove('PAY-1', 'rahul');
  assert.equal(blocked.result, false);
  assert.match(blocked.errorMessage, /Approver Promise/);
  await assert.rejects(call('signPromise', { issueKey: 'PAY-1', answers: { reviewed: true } }, 'rahul'), /Tick every statement/);
  await call('signPromise', { issueKey: 'PAY-1', answers: { reviewed: true, rollback: true, independent: true } }, 'rahul');
  const v = await approve('PAY-1', 'rahul');
  assert.equal(v.result, true);
  const receipt = (await lib.receipts.getReceiptsForIssue('PAY-1'))[0];
  assert.ok(receipt.promises.rahul, 'promise frozen into the receipt');
});

/* ======================= F24 sample picker + rule tags ======================= */

test('F24 pure: same seed = same sample; tag filter works', () => {
  const rs = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, hash: `h${i}`, approvedAt: '2026-11-01T00:00:00.000Z', ruleTags: i % 2 ? ['PCI-DSS 6.4 separation of duties'] : [] }));
  const a = lib.audit.pickSample(rs, { size: 10, seed: 'auditor-42' });
  const b = lib.audit.pickSample(rs, { size: 10, seed: 'auditor-42' });
  const c = lib.audit.pickSample(rs, { size: 10, seed: 'other' });
  assert.deepEqual(a.receipts.map((r) => r.seq), b.receipts.map((r) => r.seq));
  assert.notDeepEqual(a.receipts.map((r) => r.seq), c.receipts.map((r) => r.seq));
  const t = lib.audit.pickSample(rs, { size: 50, seed: 'x', tag: 'PCI-DSS 6.4 separation of duties' });
  assert.equal(t.population, 20);
  assert.equal(t.size, 20);
});

test('F24 e2e: receipts carry rule tags; sample action is admin-only and repeatable', async () => {
  await setConfig({ activePacks: ['SOX'] });
  await approve('PAY-1', 'rahul');
  const receipt = (await lib.receipts.getReceiptsForIssue('PAY-1'))[0];
  assert.ok(receipt.ruleTags.includes('SOX segregation of duties'));
  const denied = await action('pickAuditSampleAction', { size: 5, seed: 's' }, 'rahul');
  assert.equal(denied.ok, false);
  fake.site.currentUser = 'admin';
  const s1 = await action('pickAuditSampleAction', { size: 5, seed: 's', ruleTag: 'SOX segregation of duties' }, 'admin');
  assert.equal(s1.ok, true);
  assert.equal(s1.releases[0].issueKey, 'PAY-1');
  await setConfig({ auditSpaceKey: 'AUD' });
  const pub = await call('publishSample', { size: 5, seed: 's' }, 'admin');
  assert.ok(pub.pageId);
  assert.equal(pub.attached, true);
});

/* ======================= F26 AI agents count as people ======================= */

test('F26 e2e: an AI agent can never approve', async () => {
  const v = await tryApprove('PAY-1', 'bot');
  assert.equal(v.result, false);
  assert.match(v.errorMessage, /agent/i);
});

test('F26 e2e: the owner of an AI agent that did the work cannot approve it', async () => {
  await setConfig({ agentOwners: [{ agentId: 'bot', ownerId: 'rahul', name: 'Rovo Dev' }] });
  fake.site.issues['PAY-1'].fields.assignee = { accountId: 'bot', accountType: 'app' };
  const v = await tryApprove('PAY-1', 'rahul');
  assert.equal(v.result, false, 'rahul owns the agent that is doing the work');
  const ok = await tryApprove('PAY-1', 'meera');
  assert.equal(ok.result, true);
  const view = await call('getOverview', { issueKey: 'PAY-1' }, 'meera');
  assert.equal(view.agents[0].accountId, 'bot');
  assert.equal(view.agents[0].ownerId, 'rahul');
});

/* ===================== F27 risk board + weekly summary ===================== */

test('F27 pure: heat levels and weekly text', () => {
  assert.equal(lib.board.heat({ blocks: 0, overrides: 0, drift: 0, mismatches: 0 }), 'GREEN');
  assert.equal(lib.board.heat({ blocks: 0, overrides: 0, drift: 0, mismatches: 2 }), 'RED');
  const board = lib.board.buildBoard({
    receipts: [{ issueKey: 'PAY-1', approvedAt: '2026-11-20T00:00:00Z', risk: { reasons: ['Touches Payments (+2)'] } }],
    blocks: [{ issueKey: 'PAY-1', at: '2026-11-20T00:00:00Z', areas: ['Payments'] }],
    overrides: [],
    deploys: [{ issueKey: 'PAY-1', at: '2026-11-21T00:00:00Z', verdict: 'MISMATCH' }],
    states: {},
  });
  assert.equal(board.teams[0].name, 'PAY');
  assert.equal(board.teams[0].mismatches, 1);
  const text = lib.board.weeklyText(board).join(' ');
  assert.match(text, /1 releases, 1 blocked/);
  assert.doesNotMatch(text, /combo|toxic/i, 'no F20 power-combo content');
});

test('F27 e2e: board shows blocks; weekly job writes a Confluence page', async () => {
  await approve('PAY-1', 'priya'); // blocked (SoD) -> block-log
  await approve('PAY-1', 'rahul');
  const board = await call('getBoard', { days: 30 }, 'admin');
  assert.equal(board.totals.blocks, 1);
  assert.equal(board.totals.releases, 1);
  await setConfig({ auditSpaceKey: 'AUD', weeklySummary: true });
  const page = await app.weekly(new Date());
  assert.ok(page.pageId);
  assert.ok(Object.values(fake.site.confluencePages).some((p) => p.title === 'VaultGate weekly risk summary'));
  assert.ok((await kvs.get('weekly-last')).text.length >= 2);
});

/* ======================= F28 quick check "Can I approve this?" ======================= */

test('F28 e2e: instant YES / NO with the reason', async () => {
  const no = await action('canIApprove', { issueKey: 'PAY-1' }, 'priya');
  assert.equal(no.answer, 'NO');
  assert.equal(no.reason, 'SOD');
  const yes = await action('canIApprove', { issueKey: 'PAY-1' }, 'rahul');
  assert.equal(yes.answer, 'YES');
  const anon = await action('canIApprove', { issueKey: 'PAY-1' }, null);
  assert.equal(anon.ok, false);
});

/* ============================ F29 runs on Atlassian ============================ */

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');

test('F29: no outside servers — manifest has no external egress or remotes', () => {
  assert.doesNotMatch(manifest, /^\s*external:/m);
  assert.doesNotMatch(manifest, /^remotes:/m);
  assert.doesNotMatch(manifest, /^\s*endpoint:/m);
});

test('F29: no paid Forge LLM / container modules', () => {
  assert.doesNotMatch(manifest, /^\s*(llm|containers?|services):/m, 'no LLM / container modules');
  assert.doesNotMatch(manifest, /forge:llm|forge:container/i);
  const pkg = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  assert.doesNotMatch(pkg, /@forge\/llm/);
});

/* ============== NOT_NOW: F20 and F25 must not be built or deployed ============== */

test('NOT_NOW: F20 power combos and F25 boss-pressure are not in the app', () => {
  const files = readdirSync(new URL('../src/lib/', import.meta.url), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => `src/lib/${f}`)
    .concat(['src/resolvers.js', 'src/actions.js', 'src/frontend/panel.jsx', 'src/frontend/admin.jsx', 'manifest.yml', 'resource/agent/prompt.txt']);
  for (const f of files) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /power.?combo|toxic.?combo|boss.?pressure|reporting.?line|\bF20\b|\bF25\b/i, `${f} must not contain F20/F25`);
  }
});

/* ===================== Jugal's review: deploys, packs, rule file ===================== */

test('F19: the same deploy reported twice is one row (reported 2×), no second comment', async () => {
  await approve('PAY-1', 'rahul'); // approved without a commit id -> UNVERIFIED
  const first = await action('reportDeploymentAction', { issueKey: 'PAY-1', commitId: SHA }, 'ci');
  const n = comments('PAY-1').length;
  const again = await action('reportDeploymentAction', { issueKey: 'PAY-1', commitId: SHA }, 'ci');
  assert.equal(first.verdict, 'UNVERIFIED');
  assert.equal(again.repeat, true);
  assert.equal(comments('PAY-1').length, n, 'no repeat comment');
  const log = (await kvs.get('deploy-log')).filter((d) => d.issueKey === 'PAY-1');
  assert.equal(log.length, 1);
  assert.equal(log[0].reports, 2);
  await action('reportDeploymentAction', { issueKey: 'PAY-1', commitId: SHA, environment: 'staging' }, 'ci');
  assert.equal((await kvs.get('deploy-log')).filter((d) => d.issueKey === 'PAY-1').length, 2, 'another environment is its own row');
  // Old logs with duplicates are grouped for display.
  const grouped = lib.shipcheck.groupDeploys([{ issueKey: 'X', sha: 'a', environment: 'p', verdict: 'UNVERIFIED', at: '1' }, { issueKey: 'X', sha: 'a', environment: 'p', verdict: 'UNVERIFIED', at: '2' }]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].reports, 2);
  assert.equal(grouped[0].at, '2');
});

test('Packs: international standards first, RBI only as a regional example; every pack lists its rules and only tightens', () => {
  const list = lib.packs.listPacks([]);
  assert.equal(list[0].id, 'ISO27001');
  assert.equal(list.find((p) => p.id === 'RBI').scope, 'regional');
  assert.ok(list.filter((p) => p.id !== 'RBI').every((p) => p.scope === 'international'));
  assert.ok(list.every((p) => p.rules.length > 0));
  const loose = { ...lib.config.DEFAULT_CONFIG, blockOnUnreadable: false, precheckBlocks: false, reopenOnDrift: false, requireSecondAdmin: false, quorum: { LOW: 1, MEDIUM: 3, HIGH: 4, CRITICAL: 5 }, expiryDays: 7 };
  for (const p of list) {
    const next = lib.packs.applyPack(loose, p.id);
    for (const l of ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) assert.ok(next.quorum[l] >= loose.quorum[l], `${p.id} never lowers quorum`);
    assert.ok(next.expiryDays <= loose.expiryDays, `${p.id} never lengthens expiry`);
  }
  assert.equal(lib.packs.applyPack(loose, 'ISO27001').blockOnUnreadable, true);
});

const { parseRuleFile, RULE_FILE_TEMPLATE } = await import('../src/lib/record/rulefile.js');
const ruleFile = (rules, extra = {}) => JSON.stringify({ format: 'vaultgate-rules/1', name: 'Test policy', rules, ...extra });

test('Rule file: the template is valid and only tightens', () => {
  const cfg = lib.config.DEFAULT_CONFIG;
  const r = parseRuleFile(JSON.stringify(RULE_FILE_TEMPLATE), cfg);
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.next.quorum.CRITICAL, 3);
  assert.equal(r.next.expiryDays, 10);
  assert.ok(r.next.protectedPaths.some((p) => p.pattern === 'src/ledger/'));
  assert.ok(r.next.protectedPaths.some((p) => p.pattern === 'src/payments/crypto/'), 'existing rules kept');
  assert.equal(r.next.failClosed, true);
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
});

test('Rule file guardrails: weakening, unknown keys, people, switching off, bad format are all rejected as a whole', () => {
  const cfg = lib.config.DEFAULT_CONFIG;
  const bad = (text, re) => { const r = parseRuleFile(text, cfg); assert.equal(r.ok, false); assert.ok(r.errors.some((e) => re.test(e)), r.errors.join(' | ')); assert.equal(r.next, undefined); };
  bad(ruleFile({ quorum: { HIGH: 1 } }), /weaken/);
  bad(ruleFile({ expiryDays: 60 }), /weaken/);
  bad(ruleFile({ codeEvidenceMinRisk: 'CRITICAL' }), /weaken/);
  bad(ruleFile({ protectedPaths: [{ pattern: 'src/payments/crypto/', rule: 'x', minRisk: 'LOW' }] }), /weaken/);
  bad(ruleFile({ precheckBlocks: false }), /only switch this ON/);
  bad(ruleFile({ failClosed: false }), /not a rule a file can set/);
  bad(ruleFile({ contractors: ['abc'] }), /not a rule a file can set/);
  bad(ruleFile({ cabMembers: ['abc'] }), /not a rule a file can set/);
  bad(ruleFile({ quorum: { HIGH: 3 } }, { extra: 1 }), /Unknown field/);
  bad(JSON.stringify({ format: 'other', name: 'x', rules: { expiryDays: 5 } }), /format/);
  bad('not json', /JSON/);
  bad('', /empty/);
  bad(ruleFile({ protectedPaths: [{ pattern: '../etc', rule: 'x', minRisk: 'HIGH' }] }), /pattern/);
  bad(ruleFile({ freezeWindows: [{ name: 'x', start: '2027-02-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }] }), /after/);
  bad('{"a":"' + 'x'.repeat(21000) + '"}', /too large/);
  // One good + one bad rule: nothing at all is applied.
  bad(ruleFile({ quorum: { CRITICAL: 4 }, expiryDays: 90 }), /weaken/);
});

test('Rule file e2e: preview changes nothing; proposing needs a second admin and is recorded with the file fingerprint', async () => {
  await setConfig({ requireSecondAdmin: true });
  const before = await kvs.get('config');
  const text = ruleFile({ quorum: { CRITICAL: 4 }, freezeMonthDays: [{ name: 'Month-end', days: [30, 31] }] });
  const preview = await call('previewRuleFile', { text }, 'admin');
  assert.equal(preview.ok, true);
  assert.ok(preview.items.length >= 2);
  assert.deepEqual(await kvs.get('config'), before, 'preview changes nothing');
  const weak = await call('previewRuleFile', { text: ruleFile({ expiryDays: 365, codeEvidenceMinRisk: 'HIGH' }) }, 'admin');
  assert.ok(weak.errors.some((e) => /expiryDays/.test(e)));
  assert.equal((await call('previewRuleFile', { text: ruleFile({ codeEvidenceMinRisk: 'HIGH' }) }, 'admin')).ok, true, 'NEVER -> HIGH is stricter');
  assert.equal(weak.ok, false);
  await assert.rejects(call('previewRuleFile', { text }, 'rahul'), /administrators/);
  const res = await call('applyRuleFile', { text }, 'admin');
  assert.equal(res.ok, true);
  assert.equal(res.applied, false, 'waits for a second admin');
  assert.match(res.proposal.label, /Custom rule pack "Test policy" \(SHA-256 [0-9a-f]{16}\)/);
  await call('approveSettings', { id: res.proposal.id }, 'admin2');
  const cfg = await kvs.get('config');
  assert.equal(cfg.quorum.CRITICAL, 4);
  assert.ok(cfg.freezeMonthDays.some((w) => w.name === 'Month-end'));
  assert.equal(cfg.failClosed, true);
});
