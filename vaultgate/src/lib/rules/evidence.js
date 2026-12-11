/**
 * Evidence collection — F1 "Deep SoD check", data-gathering half.
 *
 * Starting from a release ticket, walk outwards through everything connected
 * to it, up to `config.depth` steps ("hops"):
 *
 *   hop 0  the ticket itself, its sub-tasks and the Confluence pages linked to it
 *   hop 1  its parent (epic), the tickets linked to it, and *their* pages
 *   hop 2  one step further (parent of the epic, links of links...)
 *
 * For every item we record who was involved and how ("created", "edited",
 * "is assigned"). The result is plain JSON, which:
 *   - the SoD rules (sod.js) evaluate against an approver,
 *   - the issue panel draws as the chain map,
 *   - the receipt chain fingerprints at approval time.
 */
import { getIssue, getChangelog, getRemoteLinks, getIssueProperty } from '../atlassian/jira.js';
import { describePage } from '../atlassian/confluence.js';
import { kvs } from '@forge/kvs';
import { collectAdfUrls, extractConfluencePageId, hashValue, adfToText } from './util.js';
import { verifyAttestations, codeEvidence, getIntakeSecret, ATTESTATION_PROPERTY } from '../change/code.js';

const MAX_ISSUES = 25; // safety limits so a huge web of links can't time out the check
const MAX_PAGES = 15;

/**
 * Turn a raw Jira changelog field name into plain words for people to read.
 * Jira reports some fields by their internal name (e.g. "AgentSession",
 * "IssueParentAssociation"), so we split camelCase and lower-case it:
 *   "AgentSession" -> "agent session", "description" -> "description".
 */
function friendlyField(field) {
  return String(field)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
}

/** Find Confluence page ids linked from an issue (remote links + description). */
async function findLinkedPageIds(issue) {
  const ids = new Set();
  try {
    const links = await getRemoteLinks(issue.key);
    for (const link of links) {
      const fromGlobal = extractConfluencePageId(link.globalId);
      const fromUrl = extractConfluencePageId(link.object?.url);
      const isConfluence = link.application?.type === 'com.atlassian.confluence'
        || /\/wiki\//.test(link.object?.url || '');
      if (isConfluence && (fromGlobal || fromUrl)) ids.add(fromGlobal || fromUrl);
    }
  } catch (error) {
    // Remote links are optional evidence; keep going without them.
    console.warn(`VaultGate: could not read remote links for ${issue.key}: ${error.message}`);
  }
  for (const url of collectAdfUrls(issue.fields?.description)) {
    if (/\/wiki\//.test(url)) {
      const id = extractConfluencePageId(url);
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

/** When did the issue enter its current status? (from the changelog) */
function findStatusEnteredAt(issue, changelog) {
  let enteredAt = issue.fields?.created || null;
  for (const entry of changelog) {
    if (entry.items?.some((item) => item.fieldId === 'status' || item.field === 'status')) {
      if (!enteredAt || entry.created > enteredAt) enteredAt = entry.created;
    }
  }
  return enteredAt;
}

/**
 * Collect all evidence for a release ticket.
 * @param {string} issueKey
 * @param {object} config  settings from config.js
 */
export async function collectEvidence(issueKey, config) {
  const depth = config.depth;
  const ignored = new Set((config.ignoredFields || []).map((f) => f.toLowerCase()));

  const involvement = []; // { accountId, kind, label, hop, ref, refType, url?, when? }
  const issues = []; // tickets visited, for the chain map
  const pages = []; // Confluence pages visited
  const warnings = [];
  // Parts of the chain VaultGate could NOT read (no access, deleted, error).
  // They were not checked, which is different from "checked and clean".
  const unchecked = [];

  const seenIssues = new Set();
  const seenPages = new Set();
  const pageQueue = []; // { id, hop, viaIssue }

  const add = (accountId, entry) => {
    if (accountId) involvement.push({ accountId, ...entry });
  };
  // F26: remember which accounts are apps / bots / AI agents (accountType != "atlassian").
  const accountTypes = {};
  const seeUser = (u) => {
    if (u?.accountId && u.accountType) accountTypes[u.accountId] = u.accountType;
  };

  // Breadth-first walk over tickets.
  let frontier = [{ key: issueKey, hop: 0, relation: 'release ticket' }];
  let root = null;
  let statusEnteredAt = null;

  while (frontier.length && issues.length < MAX_ISSUES) {
    const next = [];
    // Each "layer" is fetched in parallel to stay fast inside the validator.
    const layer = frontier.filter((item) => !seenIssues.has(item.key)).slice(0, MAX_ISSUES - issues.length);
    layer.forEach((item) => seenIssues.add(item.key));

    const loaded = await Promise.all(layer.map(async (item) => {
      try {
        const issue = await getIssue(item.key);
        // Changelogs are expensive; only read them for the ticket and its direct neighbours.
        const changelog = item.hop <= 1 ? await getChangelog(item.key) : [];
        const pageIds = await findLinkedPageIds(issue);
        return { item, issue, changelog, pageIds };
      } catch (error) {
        warnings.push(`Could not read ticket ${item.key}: ${error.message}`);
        unchecked.push({ kind: 'issue', ref: item.key, reason: error.message });
        return null;
      }
    }));

    for (const result of loaded) {
      if (!result) continue;
      const { item, issue, changelog, pageIds } = result;
      const f = issue.fields || {};
      const ref = issue.key;
      const isRoot = item.key === issueKey;
      const name = isRoot ? 'this ticket' : `${item.relation} ${ref}`;

      if (isRoot) {
        root = {
          key: issue.key,
          id: issue.id,
          summary: f.summary,
          status: f.status?.name,
          statusCategory: f.status?.statusCategory?.key,
          projectKey: f.project?.key,
          created: f.created,
          updated: f.updated,
          // Fingerprint of what the ticket *says*, so later edits are detectable.
          contentHash: hashValue({ summary: f.summary || '', description: f.description || null }),
          // Linked tickets that block this one and are not done yet (Jira
          // includes each linked ticket's status in the link itself).
          openBlockers: (f.issuelinks || [])
            .filter((l) => l.inwardIssue && /block/i.test(l.type?.inward || '') && l.inwardIssue.fields?.status?.statusCategory?.key !== 'done')
            .map((l) => l.inwardIssue.key),
          assigneeId: f.assignee?.accountId || null,
          reporterId: f.reporter?.accountId || null,
          creatorId: f.creator?.accountId || null,
          // Part B: plain text, labels and components for the pre-check (F10) and risk score (F12).
          text: `${f.summary || ''}
${adfToText(f.description)}`.slice(0, 20000),
          labels: f.labels || [],
          components: (f.components || []).map((c) => c.name),
          priority: f.priority?.name || null,
          issueType: f.issuetype?.name || null,
          linkCount: (f.issuelinks || []).length,
        };
        statusEnteredAt = findStatusEnteredAt(issue, changelog);
      }

      issues.push({
        key: issue.key,
        summary: f.summary,
        hop: item.hop,
        relation: item.relation,
        issueType: f.issuetype?.name,
        status: f.status?.name,
      });

      [f.creator, f.reporter, f.assignee].forEach(seeUser);
      changelog.forEach((e) => seeUser(e.author));
      add(f.creator?.accountId, { kind: 'created', label: `created ${name}`, hop: item.hop, ref, refType: 'issue', when: f.created });
      if (f.reporter?.accountId !== f.creator?.accountId) {
        add(f.reporter?.accountId, { kind: 'reported', label: `are the reporter of ${name}`, hop: item.hop, ref, refType: 'issue' });
      }
      add(f.assignee?.accountId, { kind: 'assigned', label: `are assigned to ${name}`, hop: item.hop, ref, refType: 'issue' });

      // Everyone who edited the ticket's content (not just moved it on a board).
      const editors = new Map();
      for (const entry of changelog) {
        const fields = (entry.items || [])
          .map((i) => i.field)
          .filter((field) => field && !ignored.has(String(field).toLowerCase()));
        if (!fields.length || !entry.author?.accountId) continue;
        const existing = editors.get(entry.author.accountId) || { fields: new Set(), when: entry.created };
        fields.forEach((field) => existing.fields.add(field));
        if (entry.created > existing.when) existing.when = entry.created;
        editors.set(entry.author.accountId, existing);
      }
      for (const [accountId, info] of editors) {
        add(accountId, {
          kind: 'edited',
          label: `edited ${name} (${[...info.fields].slice(0, 4).map(friendlyField).join(', ')})`,
          hop: item.hop,
          ref,
          refType: 'issue',
          when: info.when,
        });
      }

      for (const id of pageIds) pageQueue.push({ id, hop: item.hop, viaIssue: issue.key });

      // Queue neighbours for the next layer.
      if (item.hop < depth) {
        if (f.parent?.key) next.push({ key: f.parent.key, hop: item.hop + 1, relation: 'parent' });
        for (const link of f.issuelinks || []) {
          const other = link.inwardIssue || link.outwardIssue;
          const verb = link.inwardIssue ? link.type?.inward : link.type?.outward;
          if (other?.key) next.push({ key: other.key, hop: item.hop + 1, relation: `linked (${verb || 'related'})` });
        }
        if (isRoot) {
          for (const sub of f.subtasks || []) next.push({ key: sub.key, hop: item.hop, relation: 'sub-task' });
        }
      }
    }
    frontier = next;
  }

  if (!root) throw new Error(`VaultGate could not read ${issueKey}.`);

  // Confluence pages (specs, risk policies, designs).
  const uniquePages = pageQueue.filter((p) => {
    if (seenPages.has(p.id)) return false;
    seenPages.add(p.id);
    return true;
  }).slice(0, MAX_PAGES);

  const described = await Promise.all(uniquePages.map(async (p) => ({ ...p, info: await describePage(p.id) })));
  for (const { id, hop, viaIssue, info } of described) {
    if (!info.ok) {
      warnings.push(`Could not read linked Confluence page ${id} (${info.status || 'error'}). It was not checked.`);
      unchecked.push({ kind: 'page', ref: id, reason: info.status === 403 || info.status === 401 ? 'VaultGate has no access to this page' : info.status === 404 ? 'page not found (deleted or moved)' : (info.error || 'could not be read') });
      pages.push({ id, hop, viaIssue, ok: false, title: `Page ${id}` });
      continue;
    }
    pages.push({
      id: info.id,
      title: info.title,
      version: info.version,
      bodyHash: info.bodyHash,
      webui: info.webui,
      hop,
      viaIssue,
      ok: true,
      openTasks: info.openTasks || 0,
    });
    const where = hop === 0 ? `the linked doc "${info.title}"` : `"${info.title}" (linked from ${viaIssue})`;
    // Group versions per author so the reason reads "edited ... (v2, v5)".
    const byAuthor = new Map();
    for (const v of info.editors) {
      if (!v.accountId) continue;
      const list = byAuthor.get(v.accountId) || [];
      list.push(v);
      byAuthor.set(v.accountId, list);
    }
    for (const [accountId, versions] of byAuthor) {
      const latest = versions.reduce((a, b) => (a.version > b.version ? a : b));
      const created = versions.some((v) => v.version === 1);
      add(accountId, {
        kind: created ? 'wrote' : 'edited',
        label: `${created ? 'wrote' : 'edited'} ${where} (v${versions.map((v) => v.version).sort((a, b) => a - b).join(', v')})`,
        hop,
        ref: info.id,
        refType: 'page',
        url: info.webui,
        when: latest.when,
      });
    }
  }

  // F8 "AI loophole": whoever asked an AI assistant to write code for this
  // ticket counts as an author (recorded by the MCP tool register-ai-change).
  const aiChanges = (await kvs.get(`ai-changes:${issueKey}`)) || [];
  for (const change of aiChanges) {
    add(change.requestedBy, {
      kind: 'ai-requested',
      label: `asked an AI assistant (${change.tool || 'AI'}) to write code for this ticket`,
      hop: 0,
      ref: root.key,
      refType: 'issue',
      when: change.at,
    });
  }

  // Code evidence: PR authors and commit authors from SIGNED attestations
  // count as involved, exactly like the ticket and doc authors above.
  // If the property can't be read, that is reported, never treated as "no problem".
  let codeProperty = null;
  try {
    codeProperty = await getIssueProperty(root.key, ATTESTATION_PROPERTY);
  } catch (error) {
    warnings.push(`Could not read the code evidence on ${root.key} (${error.message}). Code authors were not checked.`);
    unchecked.push({ kind: 'code', ref: root.key, reason: error.message });
  }
  const verified = verifyAttestations(codeProperty, root.key, codeProperty ? await getIntakeSecret() : null);
  const code = codeEvidence(verified.valid, config.codeIdentities || [], verified.rejected);
  for (const entry of code.involvement) {
    const { accountId, ...rest } = entry;
    add(accountId, { ...rest, hop: 0 });
  }

  // F26 "AI agents count as people too": every agent/bot account in the chain
  // is linked to its human owner, and the OWNER counts as an author.
  const owners = new Map((config.agentOwners || []).map((a) => [a.agentId, a]));
  const agents = [];
  for (const entry of [...involvement]) {
    const registered = owners.get(entry.accountId);
    const isAgent = Boolean(registered) || Boolean(accountTypes[entry.accountId] && accountTypes[entry.accountId] !== 'atlassian');
    if (!isAgent) continue;
    entry.isAgent = true;
    if (!agents.some((a) => a.accountId === entry.accountId)) {
      agents.push({ accountId: entry.accountId, name: registered?.name || null, ownerId: registered?.ownerId || null });
    }
    if (registered?.ownerId) {
      add(registered.ownerId, {
        kind: 'agent-owner',
        label: `own the AI agent${registered.name ? ` "${registered.name}"` : ''}, which ${entry.label.replace(/^are /, 'is ')}`,
        hop: entry.hop,
        ref: entry.ref,
        refType: entry.refType,
        url: entry.url,
        when: entry.when,
      });
    }
  }
  for (const agent of agents.filter((a) => !a.ownerId)) {
    warnings.push(`An AI agent / bot account (${agent.accountId}) worked on this chain but has no human owner registered in VaultGate settings, so its owner could not be checked.`);
  }

  return {
    agents,
    accountTypes,
    aiChanges,
    collectedAt: new Date().toISOString(),
    depth,
    root,
    statusEnteredAt,
    issues,
    pages,
    // Code: who wrote and who reviewed it, from signed attestations (code.js).
    code: {
      available: code.available,
      reason: code.reason || null,
      source: code.source || null,
      prs: code.prs,
      unmapped: code.unmapped,
      findings: code.findings,
      rejected: code.rejected,
      latestMergeSha: code.latestMergeSha,
    },
    codeFiles: code.files,
    involvement,
    warnings,
    unchecked,
  };
}
