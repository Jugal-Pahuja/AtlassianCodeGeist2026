/**
 * Tests for the Rovo agent / MCP tools added for Change Autopilot, code
 * evidence, the Review room, Auditor Autopilot and bypasses, plus the fix
 * that a BYPASS record is never reported as an approval.
 *
 * Run with:  npm test
 */
import { test, mock, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
let validate;
let onIssueUpdated;
let code;

before(async () => {
  app = await import('../src/index.js');
  ({ validate } = await import('../src/validator.js'));
  ({ onIssueUpdated } = await import('../src/events.js'));
  code = await import('../src/lib/change/code.js');
});

const user = (accountId) => ({ accountId, accountType: 'atlassian' });
const SECRET = 'agent-test-secret-0123456789';

beforeEach(() => {
  kvs.store.clear();
  kvs.secrets.clear();
  kvs.store.set('config', {
    quorum: { LOW: 1, MEDIUM: 1, HIGH: 1, CRITICAL: 1 }, precheckBlocks: false, fastLane: false, requireSecondAdmin: false,
    codeEvidenceMinRisk: 'NEVER', changeAutopilot: true, cabMembers: ['cab1'], standardChanges: [{ id: 'copy', name: 'Copy change', maxRisk: 'LOW' }],
    codeIdentities: [{ accountId: 'priya', ids: ['github:priya-dev'] }, { accountId: 'rahul', ids: ['github:rahul-k'] }],
  });
  fake = createSite();
  fake.site.issues['OPS-1'] = {
    key: 'OPS-1', id: '70001',
    fields: {
      summary: 'Update help text', description: null, status: { name: 'Ready', statusCategory: { key: 'indeterminate' } },
      project: { key: 'OPS' }, issuetype: { name: 'Task' }, created: '2026-11-20T09:00:00.000Z', updated: '2026-11-20T09:00:00.000Z',
      issuelinks: [], subtasks: [], labels: ['std-copy'], creator: user('lead'), reporter: user('lead'), assignee: null,
    },
  };
  fake.site.changelogs['OPS-1'] = [];
  fake.site.remoteLinks['OPS-1'] = [];
  fake.site.admins.add('admin');
});

const action = (name, payload, accountId) => {
  fake.site.currentUser = accountId;
  return app[name](payload, { principal: accountId ? { accountId } : undefined });
};

function statusEvent(key, by, to = '2') {
  const i = fake.site.issues[key];
  return {
    eventType: 'avi:jira:updated:issue', atlassianId: by, eventCreatedDate: new Date().toISOString(),
    issue: { id: i.id, key, fields: { status: i.fields.status, project: i.fields.project, summary: i.fields.summary } },
    changelog: { id: `c-${Math.random()}`, items: [{ field: 'status', fieldId: 'status', fromString: 'Ready', toString: 'Approved', to }] },
  };
}

test('Manifest: every agent and MCP tool points to an action whose function is exported', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  for (const key of ['get-change-lane', 'get-code-evidence', 'get-review-record', 'answer-audit-requests', 'list-bypasses']) {
    assert.match(manifest, new RegExp(`- key: ${key}\\b`), key);
  }
  for (const handler of ['getChangeLane', 'getCodeEvidence', 'getReviewRecord', 'answerAuditRequestsAction', 'listBypassesAction']) {
    assert.equal(typeof app[handler], 'function', handler);
  }
});

test('check-release: a BYPASS record is never reported as the approval receipt', async () => {
  // Guard status 2, then move the ticket there without the check.
  await validate({ issue: { key: 'OPS-1', id: '70001' }, user: { accountId: 'lead' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  await onIssueUpdated(statusEvent('OPS-1', 'lead'));
  const r = await action('checkRelease', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(r.clearedToShip, 'NO');
  assert.equal(r.receipt, null);
  assert.match(r.bypassed, /WITHOUT the VaultGate check/);
});

test('get-change-lane: lane, template and reasons from the fixed rules', async () => {
  const r = await action('getChangeLane', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(r.ok, true);
  assert.equal(r.autopilotOn, true);
  assert.ok(['STANDARD', 'NORMAL'].includes(r.lane));
  assert.ok(r.reasons.length > 0);
  assert.equal(r.cabConfigured, true);
});

test('get-code-evidence: pull requests, reviewers and problems from signed attestations', async () => {
  await kvs.setSecret('code-intake-secret', SECRET);
  const payload = JSON.stringify({
    provider: 'github', repository: 'bank/help', issueKeys: ['OPS-1'], sentAt: new Date().toISOString(),
    pullRequest: { id: '7', state: 'MERGED', author: { login: 'priya-dev' }, approvers: [{ login: 'priya-dev' }], mergeSha: 'abcdef1' },
    commits: [{ sha: '1234567', author: { login: 'priya-dev' } }],
  });
  fake.site.properties['OPS-1:vaultgate-code'] = { attestations: [{ payload, signature: code.signBody(payload, SECRET) }] };
  const r = await action('getCodeEvidence', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(r.available, true);
  assert.equal(r.pullRequests[0].ref, 'bank/help#7');
  assert.equal(r.pullRequests[0].author, 'priya');
  assert.equal(r.pullRequests[0].independentReviews, 0);
  assert.match(r.problems[0], /approved by github:priya-dev, who also wrote code/);
});

test('get-review-record: nothing before approval; the reviewers after', async () => {
  const before = await action('getReviewRecord', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(before.approved, false);
  kvs.store.set('config', { ...(await kvs.get('config')), changeAutopilot: false });
  const v = await validate({ issue: { key: 'OPS-1', id: '70001' }, user: { accountId: 'rahul' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  assert.equal(v.result, true);
  await onIssueUpdated(statusEvent('OPS-1', 'rahul'));
  const after = await action('getReviewRecord', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(after.approved, true);
  assert.equal(after.reviews[0].accountId, 'rahul');
  assert.equal(after.reviews[0].openedReviewRoom, false);
  assert.match(after.observations.join(' '), /without opening the Review Room/);
});

test('answer-audit-requests and list-bypasses: admin only, fixed rules, GAP never OK', async () => {
  const denied = await action('answerAuditRequestsAction', { requests: 'id,project\nA,OPS' }, 'rahul');
  assert.equal(denied.ok, false);
  const r = await action('answerAuditRequestsAction', { requests: 'id,project\nA,OPS\nB,,\n' }, 'admin');
  assert.equal(r.ok, true);
  assert.equal(r.answers[0].status, 'GAP');
  assert.equal(r.answers[1].status, 'INVALID');
  const bad = await action('answerAuditRequestsAction', { requests: 'nope' }, 'admin');
  assert.equal(bad.ok, false);

  assert.equal((await action('listBypassesAction', {}, 'rahul')).ok, false);
  await validate({ issue: { key: 'OPS-1', id: '70001' }, user: { accountId: 'lead' }, transition: { from: { id: '1' }, to: { id: '2' } } });
  await onIssueUpdated(statusEvent('OPS-1', 'lead'));
  const list = await action('listBypassesAction', {}, 'admin');
  assert.equal(list.count, 1);
  assert.equal(list.bypasses[0].issueKey, 'OPS-1');
});

/* ------------------------------ Rovo skills ------------------------------ */

import { existsSync } from 'node:fs';

/** Tiny frontmatter reader for SKILL.md (top-level "key: value" lines only). */
function frontmatter(raw) {
  const text = raw.replace(/\r\n/g, '\n'); // Windows checkouts (core.autocrlf) use CRLF
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(m, 'SKILL.md starts with a --- frontmatter block');
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2];
  }
  return { fields, body: m[2] };
}

test('Rovo skills follow Atlassian\'s rules: names, descriptions, tools, agent wiring', () => {
  const text = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // Read the rovo:skill entries without a YAML dependency: key, dir and tool list.
  const block = text.slice(text.indexOf('  rovo:skill:'), text.indexOf('  # F9 + F11'));
  const skills = block.split('    - key: ').slice(1).map((chunk) => ({
    key: chunk.split('\n')[0].trim(),
    dir: /dir: (\S+)/.exec(chunk)[1],
    tools: [...chunk.matchAll(/^\s{10}- (\S+)$/gm)].map((x) => x[1]),
  }));
  assert.equal(skills.length, 2);
  const actionKeys = new Set([...text.matchAll(/^    - key: (\S+)\n      name: /gm)].map((x) => x[1]));
  for (const s of skills) {
    const file = new URL(`../${s.dir}/SKILL.md`, import.meta.url);
    assert.ok(existsSync(file), `${s.dir}/SKILL.md exists`);
    const { fields, body } = frontmatter(readFileSync(file, 'utf8'));
    assert.equal(fields.name, s.dir.split('/').pop(), 'name matches the directory');
    assert.match(fields.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(fields.name.length <= 55);
    assert.ok(fields.description.length >= 50 && fields.description.length <= 1024);
    const allowed = fields['allowed-tools'].split(' ');
    for (const t of s.tools) {
      assert.ok(actionKeys.has(t), `${s.key}: ${t} is an action in this app`);
      assert.ok(allowed.includes(t), `${s.key}: allowed-tools includes ${t}`);
    }
    assert.ok(body.split('\n').length <= 500, 'SKILL.md body is at most 500 lines');
    assert.match(text, new RegExp(`skills:[\\s\\S]*- ${s.key}`), `${s.key} is given to the agent`);
  }
});

/* --------------------------- developer tools --------------------------- */

test('my-releases: the caller\'s open tickets, searched as the caller, with status and next step', async () => {
  fake.site.searchResults['currentUser()'] = ['OPS-1', 'SEC-2'];
  fake.site.issues['SEC-2'] = { key: 'SEC-2', id: '70002', fields: { summary: 'Secret', status: { name: 'Ready' } } };
  fake.site.privateIssues['SEC-2'] = ['someone-else'];
  kvs.store.set('state:OPS-1', { state: 'REOPENED', drift: [] });
  const r = await action('myReleases', {}, 'rahul');
  assert.equal(r.ok, true);
  assert.deepEqual(r.releases.map((x) => x.issueKey), ['OPS-1'], 'tickets the caller cannot see are never listed');
  assert.equal(r.releases[0].vaultgateState, 'REOPENED');
  assert.match(r.releases[0].nextStep, /fresh independent approval/);
  assert.equal(fake.site.searchesAs.at(-1), 'user');
  assert.equal((await action('myReleases', { projectKey: 'bad key!' }, 'rahul')).ok, false);
});

test('what-changed-after-approval: what changed, by whom and when; nothing when clean', async () => {
  const clean = await action('whatChangedAfterApproval', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(clean.changedAfterApproval, false);
  kvs.store.set('state:OPS-1', {
    state: 'REOPENED', movedTo: 'In Progress',
    drift: [{ type: 'page', title: 'Payment spec', approvedVersion: 2, newVersion: 3, summary: 'Spec edited after approval', by: 'priya', at: '2026-12-01T10:00:00Z', receiptSeq: 4 }],
  });
  const r = await action('whatChangedAfterApproval', { issueKey: 'OPS-1' }, 'rahul');
  assert.equal(r.changedAfterApproval, true);
  assert.equal(r.changes[0].what, 'Linked spec');
  assert.equal(r.changes[0].newVersion, 3);
  assert.equal(r.changes[0].by, 'priya');
  assert.equal(r.sentBackTo, 'In Progress');
});

/* ------------------- controls, rule files, receipts (agent + MCP) ------------------- */

test('explain-control: one control by id or block reason, or the whole catalogue', async () => {
  const one = await action('explainControl', { controlId: 'vg-code-1' }, 'rahul');
  assert.equal(one.control.id, 'VG-CODE-1');
  assert.ok(one.control.refs.length > 0);
  assert.match(one.note, /not legal advice/);
  assert.equal((await action('explainControl', { controlId: 'SOD' }, 'rahul')).control.id, 'VG-SOD-1');
  assert.ok((await action('explainControl', {}, 'rahul')).controls.length >= 15);
  assert.equal((await action('explainControl', { controlId: 'NOPE' }, 'rahul')).ok, false);
});

test('check-rule-file: admins only, says what would change, never applies anything', async () => {
  const before = await kvs.get('config');
  const file = JSON.stringify({ format: 'vaultgate-rules/1', name: 'Bank policy', rules: { freezeMonthDays: [{ name: 'Month-end', days: [31] }] } });
  assert.equal((await action('checkRuleFile', { ruleFile: file }, 'rahul')).ok, false, 'not an admin');
  const r = await action('checkRuleFile', { ruleFile: file }, 'admin');
  assert.equal(r.accepted, true);
  assert.ok(r.wouldChange.length > 0);
  assert.match(r.fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(await kvs.get('config'), before, 'nothing applied');
  const weak = await action('checkRuleFile', { ruleFile: JSON.stringify({ format: 'vaultgate-rules/1', name: 'x', rules: { failClosed: false } }) }, 'admin');
  assert.equal(weak.accepted, false);
  assert.ok(weak.problems.length > 0);
});

test('verify-receipt: genuine receipt passes; an edited one is caught; only visible tickets', async () => {
  const { appendReceipt } = await import('../src/lib/record/receipts.js');
  await appendReceipt({ kind: 'NORMAL', issueKey: 'OPS-1', approverId: 'rahul', approvedAt: new Date().toISOString(), evidence: { involved: [] } });
  const ok = await action('verifyReceipt', { receiptNumber: '#1' }, 'rahul');
  assert.equal(ok.genuine, true);
  assert.equal(ok.fingerprintMatches, true);
  assert.equal(ok.linkedToPrevious, true);
  const stored = await kvs.get('receipt:000001') || await kvs.get([...kvs.store.keys()].find((k) => k.startsWith('receipt:')));
  const key = [...kvs.store.keys()].find((k) => k.startsWith('receipt:'));
  kvs.store.set(key, { ...stored, approverId: 'someone-else' });
  const bad = await action('verifyReceipt', { receiptNumber: '1' }, 'rahul');
  assert.equal(bad.genuine, false);
  assert.equal(bad.fingerprintMatches, false);
  assert.equal((await action('verifyReceipt', { receiptNumber: '99' }, 'rahul')).found, false);
  assert.equal((await action('verifyReceipt', { receiptNumber: 'abc' }, 'rahul')).ok, false);
});
