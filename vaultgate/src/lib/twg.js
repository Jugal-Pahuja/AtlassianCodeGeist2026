/**
 * F15 — "Status everywhere": write each release's VaultGate status into
 * Atlassian's Teamwork Graph, so Rovo Search / Rovo Chat can answer
 * "is PAY-12 cleared?" without opening VaultGate.
 *
 * Writing to the graph needs a "connection": a Jira admin turns on the
 * VaultGate connector once in Atlassian Administration > Connected apps.
 * That calls onConnectionChange (below), which saves the connectionId and
 * publishes every known status. After that, every state change is published
 * as it happens (state.js calls publishStatus). If no connection exists yet,
 * publishing is skipped quietly — the rest of VaultGate works without it.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { asApp, route } from '@forge/api';
import TwgModule from '@forge/teamwork-graph';

// Accept both ESM and CommonJS shapes of the SDK (same trick as @forge/resolver).
const graph = TwgModule.graph || TwgModule.default?.graph;

const LABELS = {
  CLEARED: 'Cleared',
  DRIFT: 'Changed after approval',
  REOPENED: 'Changed after approval, sent back for re-approval',
  EXPIRED: 'Approval expired',
  SHIPPED: 'Shipped',
  TEMPORARY: 'Temporary (emergency override, needs review)',
  BLOCKED: 'Blocked',
  MISMATCH: 'Shipped code is not the approved code',
};

/** The Jira site's base URL, cached (needed for object links). */
async function siteUrl() {
  const cached = await kvs.get('site-url');
  if (cached) return cached;
  const res = await asApp().requestJira(route`/rest/api/3/serverInfo`);
  const url = res.ok ? (await res.json()).baseUrl : '';
  if (url) await kvs.set('site-url', url);
  return url;
}

/** Pure: build the Teamwork Graph object for one release status. */
export function buildStatusObject(issueKey, value, baseUrl, now = new Date()) {
  const label = LABELS[value.state] || value.state;
  const text = [
    `VaultGate release status for ${issueKey}: ${label}.`,
    value.receiptSeq ? `Tamper-proof receipt #${value.receiptSeq}.` : '',
    value.risk ? `Risk ${value.risk}.` : '',
    (value.drift || []).length ? `Changes after approval: ${value.drift.map((d) => d.summary).join('; ')}.` : '',
  ].filter(Boolean).join(' ');
  return {
    schemaVersion: '1.0',
    id: `vaultgate-status-${issueKey}`,
    updateSequenceNumber: now.getTime(),
    displayName: `VaultGate: ${issueKey} is ${label}`,
    description: text,
    url: `${baseUrl}/browse/${issueKey}`,
    createdAt: value.since || now.toISOString(),
    lastUpdatedAt: now.toISOString(),
    // Release status is visible to everyone in this Atlassian workspace (same
    // audience as the Jira issue property); no ticket content is copied.
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text },
    },
  };
}

async function send(connectionId, objects) {
  for (let i = 0; i < objects.length; i += 100) {
    const result = await graph.setObjects({ connectionId, objects: objects.slice(i, i + 100) });
    const rejected = result?.results?.rejected ?? [];
    if (!result?.success || rejected.length) {
      console.error('VaultGate TWG: setObjects problem', JSON.stringify({ error: result?.error, rejected }).slice(0, 1000));
    } else {
      console.log(`VaultGate TWG: ${result.results?.accepted?.length ?? 0} status object(s) accepted.`);
    }
  }
}

/** Publish one release's status (best effort; never throws). */
export async function publishStatus(issueKey, value) {
  try {
    const connectionId = await kvs.get('twg-connection');
    if (!connectionId || !graph) return false;
    await send(connectionId, [buildStatusObject(issueKey, value, await siteUrl())]);
    await kvs.set('twg-last-publish', { issueKey, at: new Date().toISOString() });
    return true;
  } catch (error) {
    console.warn(`VaultGate TWG: could not publish ${issueKey}: ${error.message}`);
    return false;
  }
}

/** graph:connector datasource handler: an admin connected / disconnected VaultGate. */
export async function onConnectionChange(request) {
  const { action, connectionId } = request || {};
  if (action === 'DELETED') {
    // Atlassian removes the ingested objects itself; we only forget the id.
    await kvs.delete('twg-connection');
    return { success: true };
  }
  await kvs.set('twg-connection', connectionId);
  // Publish every release status we already know about.
  const objects = [];
  const baseUrl = await siteUrl();
  let cursor;
  for (let guard = 0; guard < 50; guard += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith('state:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    for (const r of page.results) objects.push(buildStatusObject(r.key.slice('state:'.length), r.value, baseUrl));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  if (objects.length) await send(connectionId, objects);
  return { success: true };
}
