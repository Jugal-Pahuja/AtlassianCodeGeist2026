/**
 * Teamwork Graph probe (read-only, admin-only).
 *
 * Before VaultGate uses Teamwork Graph data in any rule, an admin can see
 * exactly what the graph returns on THEIR site: who created and reviewed pull
 * requests, which teams people are in, which commits a ticket links to.
 *
 * Nothing here feeds a decision. When graph data is used later, it may only
 * make VaultGate STRICTER (add people to "involved", flag a self-reviewed
 * pull request). It can never allow an approval or remove anyone.
 *
 * Every call runs AS THE ADMIN, so results follow their own permissions.
 */
import api from '@forge/api';

// Field shape kept minimal: only the node ids (ARIs), which carry the
// account / object id we need.
const CYPHER_GQL = `query VaultGateProbe($cypherQuery: String!, $params: CypherRequestParams) {
  cypherQuery(query: $cypherQuery, params: $params) {
    edges { node { columns { value { ... on CypherQueryResultNode { id } } } } }
  }
}`;

export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

/** The probe steps for one admin and one ticket. Pure. */
export function probeSteps({ accountId, cloudId, issueId }) {
  const steps = [
    { id: 'teams', title: 'Your Atlassian teams', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_is_in_atlassian_team]->(team:AtlassianTeam) RETURN team', params: { id: userAri(accountId) } },
    { id: 'prs-created', title: 'Pull requests you created', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_created_pull_requests]->(request:ExternalPullRequest) RETURN request', params: { id: userAri(accountId) } },
    { id: 'prs-reviewed', title: 'Pull requests you reviewed', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_reviewed_pull_requests]->(request:ExternalPullRequest) RETURN request', params: { id: userAri(accountId) } },
  ];
  if (cloudId && issueId) {
    steps.push({ id: 'ticket-commits', title: 'Commits linked to the ticket', cypher: 'MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_external_commit]->(commit:ExternalCommit) RETURN commit', params: { id: issueAri(cloudId, issueId) } });
  }
  return steps;
}

/** Node ids from a cypherQuery response. Pure. */
export function idsFrom(json) {
  const edges = json?.data?.cypherQuery?.edges || [];
  return edges.flatMap((e) => (e?.node?.columns || []).map((c) => c?.value?.id)).filter(Boolean);
}

const short = (s) => String(s || '').slice(0, 300);

async function run(query, variables) {
  const res = await api.asUser().requestTeamworkGraph(query, variables);
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  const errors = (json?.errors || []).map((e) => e.message).filter(Boolean);
  if (!res.ok || errors.length) return { ok: false, error: short(errors.join(' | ') || `HTTP ${res.status}`) };
  return { ok: true, json };
}

/**
 * Run every step and report, per step: ok, how many results, a sample of ids,
 * or Atlassian's own error text. Never throws for a failed step.
 */
export async function probeGraph({ accountId, cloudId, issueId }) {
  const results = [];
  try {
    const echo = await run('query { echo(myString: "VaultGate") }');
    results.push({ id: 'connection', title: 'Connection to Teamwork Graph', ok: echo.ok, count: null, sample: [], error: echo.error });
  } catch (error) {
    results.push({ id: 'connection', title: 'Connection to Teamwork Graph', ok: false, count: null, sample: [], error: short(error.message) });
  }
  for (const step of probeSteps({ accountId, cloudId, issueId })) {
    try {
      const r = await run(CYPHER_GQL, { cypherQuery: step.cypher, params: step.params });
      const ids = r.ok ? idsFrom(r.json) : [];
      results.push({ id: step.id, title: step.title, ok: r.ok, count: r.ok ? ids.length : null, sample: ids.slice(0, 5), error: r.error });
    } catch (error) {
      results.push({ id: step.id, title: step.title, ok: false, count: null, sample: [], error: short(error.message) });
    }
  }
  return { at: new Date().toISOString(), results };
}
