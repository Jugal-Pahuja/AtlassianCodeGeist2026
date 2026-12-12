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
// Atlassian requires named operations shaped `[company]_[operation]`, and
// only allows PERSISTED queries: each Cypher query is registered once (TWG
// Labs Query Builder) and called by its key through customQuery.
const ECHO_OP = 'vaultgate_probeEcho';
const QUERY_OP = 'vaultgate_probeQuery';
const CUSTOM_GQL = `query ${QUERY_OP}($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges { node { columns { key value {
      __typename
      ... on CypherQueryResultNode { id }
      ... on CypherQueryResultListNode { nodes { id } }
    } } } }
  }
}`;

export const KEYS_STORE = 'graph-query-keys';
// Found anywhere in what was pasted, so hidden characters copied from a web
// page (zero-width spaces, labels) don't break it. Only the key itself is kept.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Clean the query keys an admin pasted. Pure. Returns { keys, errors }. */
export function cleanKeys(input) {
  const keys = {}; const errors = [];
  for (const step of QUERY_STEPS) {
    const v = String(input?.[step.id] || '').trim();
    if (!v) continue;
    const found = v.match(UUID);
    if (found) keys[step.id] = found[0].toLowerCase();
    else errors.push(`${step.title}: a query key looks like b2c1a0f4-8e21-4c9a-9f0b-3d5e7a1c2b44.`);
  }
  return { keys, errors };
}

export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

/** The queries to register (Cypher text, each takes one parameter $id). */
export const QUERY_STEPS = [
  { id: 'teams', title: 'Your Atlassian teams', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_is_in_atlassian_team]->(team:AtlassianTeam) RETURN team', on: 'user' },
  { id: 'prs-created', title: 'Pull requests you created', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_created_pull_requests]->(request:ExternalPullRequest) RETURN request', on: 'user' },
  { id: 'prs-reviewed', title: 'Pull requests you reviewed', cypher: 'MATCH (user:AtlassianUser {ari: $id})-[:atlassian_user_reviewed_pull_requests]->(request:ExternalPullRequest) RETURN request', on: 'user' },
  { id: 'ticket-commits', title: 'Commits linked to the ticket', cypher: 'MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_external_commit]->(commit:ExternalCommit) RETURN commit', on: 'issue' },
];

/** The probe steps for one admin and one ticket. Pure. */
export function probeSteps({ accountId, cloudId, issueId }) {
  return QUERY_STEPS
    .filter((q) => q.on === 'user' || (cloudId && issueId))
    .map((q) => ({ ...q, params: { id: q.on === 'user' ? userAri(accountId) : issueAri(cloudId, issueId) } }));
}

/** Node ids from a customQuery response (single or list values). Pure. */
export function idsFrom(json) {
  const edges = json?.data?.customQuery?.edges || json?.data?.cypherQuery?.edges || [];
  return edges.flatMap((e) => (e?.node?.columns || []).flatMap((c) => {
    const v = c?.value;
    if (!v) return [];
    return v.nodes ? v.nodes.map((n) => n?.id) : [v.id];
  })).filter(Boolean);
}

const short = (s) => String(s || '').slice(0, 300);

async function run(query, variables, operationName) {
  const res = await api.asUser().requestTeamworkGraph(query, variables, operationName);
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
export async function probeGraph({ accountId, cloudId, issueId, keys = {} }) {
  const results = [];
  try {
    const echo = await run(`query ${ECHO_OP} { echo(myString: "VaultGate") }`, {}, ECHO_OP);
    results.push({ id: 'connection', title: 'Connection to Teamwork Graph', ok: echo.ok, count: null, sample: [], error: echo.error });
  } catch (error) {
    results.push({ id: 'connection', title: 'Connection to Teamwork Graph', ok: false, count: null, sample: [], error: short(error.message) });
  }
  for (const step of probeSteps({ accountId, cloudId, issueId })) {
    if (!keys[step.id]) {
      results.push({ id: step.id, title: step.title, ok: false, count: null, sample: [], error: 'Not registered yet: register this query in the Query Builder and paste its key below.' });
      continue;
    }
    try {
      const r = await run(CUSTOM_GQL, { queryKey: keys[step.id], queryParams: step.params }, QUERY_OP);
      const ids = r.ok ? idsFrom(r.json) : [];
      results.push({ id: step.id, title: step.title, ok: r.ok, count: r.ok ? ids.length : null, sample: ids.slice(0, 5), error: r.error });
    } catch (error) {
      results.push({ id: step.id, title: step.title, ok: false, count: null, sample: [], error: short(error.message) });
    }
  }
  return { at: new Date().toISOString(), results };
}

/* --------------------- Team-aware independence (warning only) --------------------- */

const MAX_PEOPLE = 8;
const TEAM_CACHE_HOURS = 1;

/** Teams two people share. Pure. */
export function sharedTeams(a, b) {
  const set = new Set(a || []);
  return [...new Set(b || [])].filter((t) => set.has(t));
}

/** One person's Atlassian team ids, via the registered "teams" query. Cached briefly. */
async function teamsOf(accountId, key, kvs) {
  const cacheKey = `teams:${accountId}`;
  const cached = await kvs.get(cacheKey);
  if (cached?.key === key) return cached.teams;
  const r = await run(CUSTOM_GQL, { queryKey: key, queryParams: { id: userAri(accountId) } }, QUERY_OP);
  if (!r.ok) throw new Error(r.error);
  const teams = idsFrom(r.json);
  await kvs.set(cacheKey, { key, teams }, { ttl: { unit: 'HOURS', value: TEAM_CACHE_HOURS } });
  return teams;
}

/**
 * Does the approver share an Atlassian team with anyone who worked on the
 * release? WARNING ONLY: the result is shown to the approver and recorded with
 * the approval for auditors. It never blocks or allows anything, and if the
 * graph cannot be read the approval is unaffected.
 * Returns null when the teams query is not set up.
 */
export async function teamOverlap({ approverId, peopleIds, keys, kvs }) {
  if (!keys?.teams || !approverId) return null;
  const others = [...new Set(peopleIds || [])].filter((id) => id && id !== approverId).slice(0, MAX_PEOPLE);
  const mine = await teamsOf(approverId, keys.teams, kvs);
  const shared = [];
  for (const id of others) {
    const common = sharedTeams(mine, await teamsOf(id, keys.teams, kvs));
    if (common.length) shared.push({ accountId: id, teams: common.length });
  }
  return { checked: others.length, shared, at: new Date().toISOString() };
}
