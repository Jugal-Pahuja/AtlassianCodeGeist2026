/**
 * Thin wrappers around the Confluence Cloud REST API (v2).
 */
import { asApp, asUser, route } from '@forge/api';
import { sha256, storageToText } from '../rules/util.js';

async function ensureOk(response, what) {
  if (response.ok) return response;
  const body = await response.text().catch(() => '');
  const error = new Error(`${what} failed (${response.status}): ${body.slice(0, 300)}`);
  error.status = response.status;
  throw error;
}

/**
 * Fetch a page (optionally a specific historical version) including its body
 * in storage format.
 */
export async function getPage(pageId, version) {
  const res = version
    ? await asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage&version=${version}`)
    : await asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
  await ensureOk(res, `Reading Confluence page ${pageId}`);
  return res.json();
}

/** Every version of a page (newest first), following pagination cursors. */
export async function getPageVersions(pageId) {
  const all = [];
  let cursor = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const res = cursor
      ? await asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/versions?limit=50&cursor=${cursor}`)
      : await asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/versions?limit=50`);
    await ensureOk(res, `Reading history of Confluence page ${pageId}`);
    const data = await res.json();
    all.push(...(data.results || []));
    const next = data._links?.next;
    if (!next) break;
    cursor = new URL(next, 'https://x').searchParams.get('cursor');
    if (!cursor) break;
  }
  return all;
}

/**
 * Summarise a page for evidence: who touched it (every version author), its
 * current version number, and a fingerprint of its current content.
 *
 * Returns `{ ok:false }` instead of throwing when the page can't be read, so
 * one broken link doesn't break the whole check — the caller decides how to
 * treat it.
 */
export async function describePage(pageId) {
  try {
    const [page, versions] = await Promise.all([getPage(pageId), getPageVersions(pageId)]);
    const editors = versions.map((v) => ({
      accountId: v.authorId,
      version: v.number,
      when: v.createdAt,
    }));
    return {
      ok: true,
      id: String(page.id),
      title: page.title,
      version: page.version?.number,
      ownerId: page.ownerId,
      authorId: page.authorId,
      bodyHash: sha256(page.body?.storage?.value || ''),
      // Unticked items in the page's Confluence task list (checklist).
      openTasks: ((page.body?.storage?.value || '').match(/<ac:task-status>\s*incomplete\s*<\/ac:task-status>/g) || []).length,
      webui: page._links?.webui,
      editors,
    };
  } catch (error) {
    return { ok: false, id: String(pageId), error: error.message, status: error.status };
  }
}

/** Plain-text body of a page version, for before/after diffs. */
export async function getPageText(pageId, version) {
  const page = await getPage(pageId, version);
  return { title: page.title, text: storageToText(page.body?.storage?.value || '') };
}
