/**
 * F18 — Rule Change Radar.
 *
 * When the risk team edits one of the bank's rule pages in Confluence (page
 * ids listed in settings), VaultGate raises an alert on the admin page.
 * The Rovo agent (not a Forge LLM) reads the new rule, breaks it into simple
 * to-dos, calls `find-affected-releases`, and then `draft-rule-tasks`.
 *
 * Drafts are only DRAFTS: nothing is created in Jira until a Jira admin
 * presses Approve on the admin page. That keeps a human in charge.
 */
import { kvs } from '@forge/kvs';
import { searchIssuesAsUser, jqlString, pickIssueType, createIssue, linkIssues, adf, assertUserCanBrowseProject } from '../atlassian/jira.js';
import { getState } from '../rules/state.js';

const DRAFTS = 'task-drafts';
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

/** Most open drafts one person may have waiting at a time (stops flooding). */
export const MAX_OPEN_DRAFTS_PER_PERSON = 10;

/**
 * Open releases whose text mentions any of the keywords.
 * Searched AS THE USER asking, so nobody learns about tickets in projects
 * they can't see.
 */
export async function findAffectedReleases(keywordText, projectKey = '') {
  const words = String(keywordText || '').split(/[,\n]/).map((w) => w.trim()).filter((w) => w.length >= 3).slice(0, 8);
  if (!words.length) throw new Error('Give one or more keywords, e.g. "card storage, encryption".');
  const scope = projectKey ? `project = ${jqlString(projectKey)} AND ` : '';
  const jql = `${scope}statusCategory != Done AND (${words.map((w) => `text ~ ${jqlString(w)}`).join(' OR ')}) ORDER BY updated DESC`;
  const issues = await searchIssuesAsUser(jql, ['summary', 'status'], 25);
  return Promise.all(issues.map(async (i) => ({
    issueKey: i.key,
    summary: i.fields?.summary,
    status: i.fields?.status?.name,
    vaultgateState: (await getState(i.key))?.state || 'NOT_APPROVED',
  })));
}

/** Save a draft (from the Rovo agent). Nothing is created yet. */
export async function draftTasks({ title, todos, projectKey, issueKeys, sourcePageId, by }) {
  const list = String(todos || '').split('\n').map((t) => t.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean).slice(0, 15);
  if (!list.length) throw new Error('Give at least one to-do (one per line).');
  const project = String(projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+$/.test(project)) throw new Error('Give the Jira project key where the tasks should go, e.g. PAY.');
  const affected = String(issueKeys || '').split(/[,\s]+/).map((k) => k.trim().toUpperCase()).filter((k) => KEY_RE.test(k)).slice(0, 25);
  // The person asking must be able to see the project the tasks would go to,
  // and may only have a limited number of drafts waiting, so drafts can't be
  // used to push other people's genuine drafts out of the list.
  await assertUserCanBrowseProject(project);
  const drafts = (await kvs.get(DRAFTS)) || [];
  if (by && drafts.filter((d) => d.draftedBy === by && d.status === 'DRAFT').length >= MAX_OPEN_DRAFTS_PER_PERSON) {
    throw new Error(`You already have ${MAX_OPEN_DRAFTS_PER_PERSON} drafts waiting for an admin. Ask an admin to approve or reject them first.`);
  }
  const draft = {
    id: `d-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    status: 'DRAFT',
    title: String(title || 'Rule change').slice(0, 200),
    todos: list,
    projectKey: project,
    affected,
    sourcePageId: sourcePageId || null,
    draftedBy: by || null,
    at: new Date().toISOString(),
  };
  drafts.push(draft);
  // Never drop a draft that is still waiting; only trim old decided ones.
  const waiting = drafts.filter((d) => d.status === 'DRAFT');
  const decided = drafts.filter((d) => d.status !== 'DRAFT').slice(-50);
  await kvs.set(DRAFTS, [...decided, ...waiting].sort((x, y) => (x.at < y.at ? -1 : 1)));
  return draft;
}

export async function getDrafts() {
  return (await kvs.get(DRAFTS)) || [];
}

/** A human approves: create one Jira task per to-do, linked to the affected releases. */
export async function approveDraft(id, approvedBy) {
  const drafts = await getDrafts();
  const draft = drafts.find((d) => d.id === id);
  if (!draft || draft.status !== 'DRAFT') throw new Error('That draft is not waiting for approval.');
  const issuetypeId = await pickIssueType(draft.projectKey);
  const created = [];
  for (const todo of draft.todos) {
    const res = await createIssue({
      project: { key: draft.projectKey },
      issuetype: { id: issuetypeId },
      summary: `${draft.title}: ${todo}`.slice(0, 250),
      labels: ['vaultgate-rule-change'],
      description: {
        type: 'doc',
        version: 1,
        content: [
          adf.paragraph(adf.text(`Rule change to-do drafted by VaultGate${draft.sourcePageId ? ` from Confluence page ${draft.sourcePageId}` : ''} and approved by `), adf.mention(approvedBy), adf.text('.')),
          adf.paragraph(adf.bold('To do: '), adf.text(todo)),
          ...(draft.affected.length ? [adf.paragraph(adf.text(`Open releases affected: ${draft.affected.join(', ')}`))] : []),
        ],
      },
    });
    created.push(res.key);
    for (const key of draft.affected.slice(0, 5)) await linkIssues(res.key, key).catch(() => false);
  }
  Object.assign(draft, { status: 'APPROVED', approvedBy, approvedAt: new Date().toISOString(), created });
  await kvs.set(DRAFTS, drafts);
  return draft;
}

export async function rejectDraft(id, by) {
  const drafts = await getDrafts();
  const draft = drafts.find((d) => d.id === id);
  if (!draft || draft.status !== 'DRAFT') throw new Error('That draft is not waiting for approval.');
  Object.assign(draft, { status: 'REJECTED', rejectedBy: by, rejectedAt: new Date().toISOString() });
  await kvs.set(DRAFTS, drafts);
  return draft;
}

export async function getAlerts() {
  return (await kvs.get('radar-alerts')) || [];
}

export async function markAlert(pageId, version, status) {
  const alerts = await getAlerts();
  const alert = alerts.find((a) => a.pageId === pageId && a.version === version);
  if (alert) {
    alert.status = status;
    await kvs.set('radar-alerts', alerts);
  }
  return alert;
}
