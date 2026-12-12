/**
 * Teamwork Graph probe: query building and response parsing (pure parts),
 * and that a failing step is reported instead of throwing.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let reply = () => ({ ok: true, status: 200, json: async () => ({ data: {} }) });
mock.module('@forge/api', { defaultExport: { asUser: () => ({ requestTeamworkGraph: async (q, v, op) => { calls.push({ q, v, op }); return reply(q, v); } }) } });
const { probeSteps, idsFrom, probeGraph, userAri, issueAri, cleanKeys } = await import('../src/lib/atlassian/graph.js');

test('probe steps use the right ids; ticket step only with a ticket', () => {
  assert.equal(userAri('abc'), 'ari:cloud:identity::user/abc');
  assert.equal(issueAri('cloud-1', '1001'), 'ari:cloud:jira:cloud-1:issue/1001');
  assert.equal(probeSteps({ accountId: 'abc' }).length, 3);
  const steps = probeSteps({ accountId: 'abc', cloudId: 'cloud-1', issueId: '1001' });
  assert.equal(steps.at(-1).params.id, 'ari:cloud:jira:cloud-1:issue/1001');
  assert.ok(steps.every((s) => /RETURN/.test(s.cypher)));
});

test('ids are read from the cypher response', () => {
  const json = { data: { customQuery: { edges: [{ node: { columns: [{ value: { id: 'ari:pr/1' } }] } }, { node: { columns: [{ value: { nodes: [{ id: 'ari:pr/2' }] } }] } }, { node: { columns: [{ value: null }] } }] } } };
  assert.deepEqual(idsFrom(json), ['ari:pr/1', 'ari:pr/2']);
  assert.deepEqual(idsFrom({}), []);
});

test('each step is reported; a refused query shows Atlassian\'s error, nothing throws', async () => {
  reply = (q) => (/echo/.test(q)
    ? { ok: true, status: 200, json: async () => ({ data: { echo: 'VaultGate' } }) }
    : { ok: true, status: 200, json: async () => ({ errors: [{ message: 'cypherQuery is not available to this app' }] }) });
  const KEY = 'b2c1a0f4-8e21-4c9a-9f0b-3d5e7a1c2b44';
  const unregistered = await probeGraph({ accountId: 'abc', cloudId: 'c', issueId: '1' });
  assert.ok(unregistered.results.slice(1).every((x) => !x.ok && /Not registered/.test(x.error)));
  calls.length = 0;
  const r = await probeGraph({ accountId: 'abc', cloudId: 'c', issueId: '1', keys: { teams: KEY, 'prs-created': KEY, 'prs-reviewed': KEY, 'ticket-commits': KEY } });
  assert.ok(calls.slice(1).every((c) => c.v.queryKey === KEY && c.v.queryParams.id.startsWith('ari:cloud:')), 'called by key with the id parameter');
  assert.equal(r.results.length, 5);
  // Atlassian requires named operations shaped company_operation.
  assert.ok(calls.every((c) => /^[a-z]{3,}_[A-Za-z]{4,}$/.test(c.op) && c.q.includes(`query ${c.op}`)));
  assert.equal(r.results[0].ok, true);
  assert.ok(r.results.slice(1).every((x) => !x.ok && /not available/.test(x.error)));
  reply = () => { throw new Error('network down'); };
  const r2 = await probeGraph({ accountId: 'abc' });
  assert.ok(r2.results.every((x) => !x.ok));
});

test('query keys: only UUIDs are saved', () => {
  assert.deepEqual(cleanKeys({ teams: ' B2C1A0F4-8E21-4C9A-9F0B-3D5E7A1C2B44 ' }).keys, { teams: 'b2c1a0f4-8e21-4c9a-9f0b-3d5e7a1c2b44' });
  assert.equal(cleanKeys({ teams: 'MATCH (n) RETURN n' }).errors.length, 1);
  assert.deepEqual(cleanKeys({ 'prs-reviewed': '\u200b25185ca2-06d6-4efa-845a-308e26d3c810\u00a0' }).keys, { 'prs-reviewed': '25185ca2-06d6-4efa-845a-308e26d3c810' }, 'hidden characters from copying are ignored');
  assert.deepEqual(cleanKeys({}).keys, {});
});

test('team overlap: shared teams are found, each person is cached, and no teams query means no check', async () => {
  const { sharedTeams, teamOverlap } = await import('../src/lib/atlassian/graph.js');
  assert.deepEqual(sharedTeams(['t1', 't2'], ['t2', 't3']), ['t2']);
  const store = new Map();
  const kv = { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); } };
  const TEAMS = { 'ari:cloud:identity::user/me': ['team/a', 'team/b'], 'ari:cloud:identity::user/priya': ['team/b'], 'ari:cloud:identity::user/sam': ['team/z'] };
  reply = (q, v) => ({ ok: true, status: 200, json: async () => ({ data: { customQuery: { edges: (TEAMS[v.queryParams.id] || []).map((id) => ({ node: { columns: [{ value: { id } }] } })) } } }) });
  assert.equal(await teamOverlap({ approverId: 'me', peopleIds: ['priya'], keys: {}, kvs: kv }), null);
  const r = await teamOverlap({ approverId: 'me', peopleIds: ['priya', 'sam', 'me'], keys: { teams: 'k' }, kvs: kv });
  assert.equal(r.checked, 2);
  assert.deepEqual(r.shared, [{ accountId: 'priya', teams: 1 }]);
  assert.ok(store.has('teams:priya'), 'cached');
});
