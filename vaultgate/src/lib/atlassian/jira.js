/**
 * Thin wrappers around the Jira Cloud REST API.
 *
 * All calls here run "as the app" (asApp). Code that runs on behalf of a
 * user (the issue panel) first checks the user can see the issue — see
 * `assertUserCanViewIssue` — before using these helpers.
 */
import { asApp, asUser, route } from '@forge/api';

/** Throw a readable error for any non-2xx response. */
async function ensureOk(response, what) {
  if (response.ok) return response;
  const body = await response.text().catch(() => '');
  throw new Error(`${what} failed (${response.status}): ${body.slice(0, 300)}`);
}

const ISSUE_FIELDS = [
  'summary', 'description', 'status', 'creator', 'reporter', 'assignee',
  'parent', 'issuelinks', 'subtasks', 'project', 'issuetype', 'updated', 'created',
  'labels', 'components', 'priority',
].join(',');

/** Fetch one issue with just the fields VaultGate needs. */
export async function getIssue(issueKeyOrId) {
  const res = await asApp().requestJira(
    route`/rest/api/3/issue/${issueKeyOrId}?fields=${ISSUE_FIELDS}`,
  );
  await ensureOk(res, `Reading issue ${issueKeyOrId}`);
  return res.json();
}

/**
 * Confirm the *current user* may view the issue. Resolvers call this first so
 * that the app's own (wider) permissions are never used to leak data.
 */
export async function assertUserCanViewIssue(issueKeyOrId) {
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKeyOrId}?fields=summary`);
  if (!res.ok) throw new Error('You do not have permission to view this issue.');
}

/**
 * Move an issue to the status called `statusName`, using whichever workflow
 * transition leads there. Runs as the app (it is triggered by an event, not
 * by a user). Returns the transition used, or null when the workflow has no
 * transition into that status from where the issue is now.
 */
export async function transitionIssueToStatus(issueKeyOrId, statusName) {
  const listRes = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/transitions`);
  await ensureOk(listRes, `Listing transitions for ${issueKeyOrId}`);
  const { transitions = [] } = await listRes.json();
  const wanted = String(statusName || '').toLowerCase();
  const match = transitions.find((t) => String(t.to?.name || '').toLowerCase() === wanted);
  if (!match) return null;
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/transitions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition: { id: match.id } }),
  });
  await ensureOk(res, `Moving ${issueKeyOrId} to "${statusName}"`);
  return { id: match.id, name: match.name, to: match.to?.name };
}

/** Full changelog of an issue (all pages). */
export async function getChangelog(issueKeyOrId) {
  const all = [];
  let startAt = 0;
  // Jira pages the changelog 100 entries at a time.
  for (;;) {
    const res = await asApp().requestJira(
      route`/rest/api/3/issue/${issueKeyOrId}/changelog?startAt=${startAt}&maxResults=100`,
    );
    await ensureOk(res, `Reading changelog of ${issueKeyOrId}`);
    const page = await res.json();
    all.push(...(page.values || []));
    if (page.isLast || !page.values?.length) break;
    startAt += page.values.length;
  }
  return all;
}

/** Remote links (Confluence pages, external URLs) attached to an issue. */
export async function getRemoteLinks(issueKeyOrId) {
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/remotelink`);
  await ensureOk(res, `Reading links of ${issueKeyOrId}`);
  return res.json();
}

/** People who could be assigned (and therefore approve) work on this issue. */
export async function getAssignableUsers(issueKey, maxResults = 50) {
  const res = await asApp().requestJira(
    route`/rest/api/3/user/assignable/search?issueKey=${issueKey}&maxResults=${maxResults}`,
  );
  await ensureOk(res, `Finding approvers for ${issueKey}`);
  return res.json();
}

/** Post a comment as the app. `adfContent` is an array of ADF paragraph nodes. */
export async function addAppComment(issueKeyOrId, adfContent) {
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: { type: 'doc', version: 1, content: adfContent } }),
  });
  await ensureOk(res, `Commenting on ${issueKeyOrId}`);
}

/** Post a comment as the current user (used by the "ask this approver" button). */
export async function addUserComment(issueKeyOrId, adfContent) {
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: { type: 'doc', version: 1, content: adfContent } }),
  });
  await ensureOk(res, `Commenting on ${issueKeyOrId}`);
}

/**
 * Store VaultGate's status on the issue as an issue property. The
 * `jira:entityProperty` module indexes it, so admins can search with JQL:
 *   issue.property[vaultgate].state = "DRIFT"
 */
export async function setIssueState(issueKeyOrId, state, extra = {}) {
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/properties/vaultgate`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state, updated: new Date().toISOString(), ...extra }),
  });
  await ensureOk(res, `Saving VaultGate state on ${issueKeyOrId}`);
}

/** Small helpers to build ADF (Atlassian Document Format) comment content. */
export const adf = {
  text: (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) }),
  bold: (text) => ({ type: 'text', text, marks: [{ type: 'strong' }] }),
  code: (text) => ({ type: 'text', text, marks: [{ type: 'code' }] }),
  mention: (accountId) => ({ type: 'mention', attrs: { id: accountId } }),
  paragraph: (...content) => ({ type: 'paragraph', content }),
};

/* ------------------------------ Part B helpers ------------------------------ */

/**
 * Count issues matching a JQL query (F11 familiarity/workload, F12 incident
 * history). Uses the cheap "approximate count" endpoint — no issue data returned.
 */
export async function countIssues(jql) {
  const res = await asApp().requestJira(route`/rest/api/3/search/approximate-count`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql }),
  });
  await ensureOk(res, 'Counting issues');
  return (await res.json()).count || 0;
}

/** Read one issue property as the app. Returns its value, or null if it is not set. */
export async function getIssueProperty(issueKeyOrId, propertyKey) {
  const res = await asApp().requestJira(route`/rest/api/3/issue/${issueKeyOrId}/properties/${propertyKey}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  await ensureOk(res, `Reading issue property ${propertyKey}`);
  return (await res.json()).value ?? null;
}

/**
 * Issues matching JQL, searched AS THE USER: Jira only returns issues that
 * person is allowed to see. Use this whenever a person (or an AI tool acting
 * for them) asks the question.
 */
export async function searchIssuesAsUser(jql, fields = ['summary'], maxResults = 50) {
  const res = await asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields, maxResults }),
  });
  await ensureOk(res, 'Searching issues');
  return (await res.json()).issues || [];
}

/** Throws unless the current user can see (browse) the project. */
export async function assertUserCanBrowseProject(projectKey) {
  const res = await asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`You do not have access to Jira project ${projectKey}.`);
}

/** Issues matching JQL (enhanced search). Returns [{ key, id, fields }]. */
export async function searchIssues(jql, fields = ['summary'], maxResults = 50) {
  const res = await asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields, maxResults }),
  });
  await ensureOk(res, 'Searching issues');
  return (await res.json()).issues || [];
}

/** One user (accountType tells people apart from apps / AI agents — F26). */
export async function getUser(accountId) {
  const res = await asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`);
  if (!res.ok) return null;
  return res.json();
}

/** Make a value safe to put inside double quotes in JQL. */
export function jqlString(value) {
  return `"${String(value).replace(/["\\]/g, ' ')}"`;
}

/** Pick a normal (non sub-task) issue type for a project, preferring "Task". */
export async function pickIssueType(projectKey) {
  const res = await asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  await ensureOk(res, `Reading issue types of ${projectKey}`);
  const data = await res.json();
  const types = (data.issueTypes || data.values || []).filter((t) => !t.subtask);
  const chosen = types.find((t) => /^task$/i.test(t.name)) || types[0];
  if (!chosen) throw new Error(`Project ${projectKey} has no usable issue type.`);
  return chosen.id;
}

/** Create an issue as the app. Retries once without optional fields if Jira rejects them. */
export async function createIssue(fields, optionalFields = {}) {
  const post = (body) => asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ fields: body }),
  });
  let res = await post({ ...fields, ...optionalFields });
  // e.g. "duedate" is not on the create screen of this project: create without it.
  if (res.status === 400 && Object.keys(optionalFields).length) res = await post(fields);
  await ensureOk(res, 'Creating review ticket');
  return res.json();
}

/** Admin-only actions check the Jira "Administer Jira" global permission AS THE USER. */
export async function assertJiraAdmin() {
  const res = await asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  const data = res.ok ? await res.json() : null;
  if (!data?.permissions?.ADMINISTER?.havePermission) {
    throw new Error('Only Jira administrators can do this.');
  }
}

/** "Relates" link between two issues (best effort; the link type may be renamed). */
export async function linkIssues(fromKey, toKey) {
  const res = await asApp().requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } }),
  });
  return res.ok;
}
