/**
 * Teamwork Graph probe: query building and response parsing (pure parts),
 * and that a failing step is reported instead of throwing.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let reply = () => ({ ok: true, status: 200, json: async () => ({ data: {} }) });
mock.module('@forge/api', { defaultExport: { asUser: () => ({ requestTeamworkGraph: async (q, v) => { calls.push({ q, v }); return reply(q, v); } }) } });
const { probeSteps, idsFrom, probeGraph, userAri, issueAri } = await import('../src/lib/atlassian/graph.js');

test('probe steps use the right ids; ticket step only with a ticket', () => {
  assert.equal(userAri('abc'), 'ari:cloud:identity::user/abc');
  assert.equal(issueAri('cloud-1', '1001'), 'ari:cloud:jira:cloud-1:issue/1001');
  assert.equal(probeSteps({ accountId: 'abc' }).length, 3);
  const steps = probeSteps({ accountId: 'abc', cloudId: 'cloud-1', issueId: '1001' });
  assert.equal(steps.at(-1).params.id, 'ari:cloud:jira:cloud-1:issue/1001');
  assert.ok(steps.every((s) => /RETURN/.test(s.cypher)));
});

test('ids are read from the cypher response', () => {
  const json = { data: { cypherQuery: { edges: [{ node: { columns: [{ value: { id: 'ari:pr/1' } }] } }, { node: { columns: [{ value: null }] } }] } } };
  assert.deepEqual(idsFrom(json), ['ari:pr/1']);
  assert.deepEqual(idsFrom({}), []);
});

test('each step is reported; a refused query shows Atlassian\'s error, nothing throws', async () => {
  reply = (q) => (/echo/.test(q)
    ? { ok: true, status: 200, json: async () => ({ data: { echo: 'VaultGate' } }) }
    : { ok: true, status: 200, json: async () => ({ errors: [{ message: 'cypherQuery is not available to this app' }] }) });
  const r = await probeGraph({ accountId: 'abc', cloudId: 'c', issueId: '1' });
  assert.equal(r.results.length, 5);
  assert.equal(r.results[0].ok, true);
  assert.ok(r.results.slice(1).every((x) => !x.ok && /not available/.test(x.error)));
  reply = () => { throw new Error('network down'); };
  const r2 = await probeGraph({ accountId: 'abc' });
  assert.ok(r2.results.every((x) => !x.ok));
});
