/**
 * F9 — Audit Room.
 *
 *   buildScorecard()   the green/red numbers for a period (pure)
 *   buildAuditPack()   one JSON file with every receipt + how to verify it
 *   publishAuditRoom() creates/updates a Confluence page with the scorecard
 *                      and attaches the audit pack as a downloadable file
 *   searchReceipts()   simple filter used by the Rovo agent ("show every
 *                      change to the loan calculator in Q3")
 *
 * The audit pack is self-checking: auditors run tools/verify-audit-pack.mjs
 * on their own computer, with no Atlassian access, and it recomputes every
 * fingerprint and chain link.
 */
import { kvs } from '@forge/kvs';
import { asApp, route } from '@forge/api';
import { verifyReceiptList, isReleaseReceipt } from './receipts.js';
import { sha256 } from '../rules/util.js';

/** "2026-Q3" -> { from, to } ; anything else -> all time. */
export function periodRange(period) {
  const m = /^(\d{4})-Q([1-4])$/i.exec(String(period || '').trim());
  if (!m) return { label: 'All time', from: null, to: null };
  const year = Number(m[1]);
  const q = Number(m[2]);
  return {
    label: `${year} Q${q}`,
    from: new Date(Date.UTC(year, (q - 1) * 3, 1)).toISOString(),
    to: new Date(Date.UTC(year, q * 3, 1)).toISOString(),
  };
}

function inRange(iso, range) {
  return (!range.from || iso >= range.from) && (!range.to || iso < range.to);
}

/** Pure scorecard. `allReceipts` must be the WHOLE chain (for verification). */
export function buildScorecard(allReceipts, breakGlassLog, period) {
  const range = periodRange(period);
  const chain = verifyReceiptList(allReceipts);
  // Release approvals only; settings changes (F17) are counted separately.
  const receipts = allReceipts.filter((r) => isReleaseReceipt(r) && inRange(r.approvedAt, range));
  const bypasses = allReceipts.filter((r) => r.kind === 'BYPASS' && inRange(r.approvedAt, range));
  const settingsChanges = allReceipts.filter((r) => r.kind === 'CONFIG_CHANGE' && inRange(r.approvedAt, range));
  const overrides = breakGlassLog.filter((e) => inRange(e.at, range));
  const normal = receipts.filter((r) => r.kind !== 'BREAK_GLASS');
  const independent = normal.filter((r) => !(r.evidence?.involved || []).includes(r.approverId));
  const fast = receipts.filter((r) => (r.warnings || []).some((w) => w.rule === 'RS-1'));
  const byRisk = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0, UNSCORED: 0 };
  for (const r of receipts) byRisk[r.risk?.level || 'UNSCORED'] += 1;
  const reviewed = overrides.filter((e) => e.reviewedAt).length;
  const pct = normal.length ? Math.round((independent.length / normal.length) * 1000) / 10 : 100;

  const lines = [
    { label: 'Releases approved', value: String(receipts.length), ok: true },
    { label: 'Checked by an independent person', value: `${pct}%`, ok: pct === 100 },
    { label: 'Emergency overrides', value: `${overrides.length} (${reviewed} reviewed)`, ok: reviewed === overrides.length },
    { label: 'Very fast approvals flagged', value: String(fast.length), ok: fast.length === 0 },
    { label: 'Approvals that skipped VaultGate', value: String(bypasses.length), ok: bypasses.length === 0 },
    { label: 'Settings changes (two-admin, F17)', value: String(settingsChanges.length), ok: settingsChanges.every((r) => r.approverId !== r.ownerId) },
    { label: 'Receipt chain', value: chain.ok ? `Intact (${allReceipts.length} receipts)` : `BROKEN at #${chain.brokenAt}`, ok: chain.ok },
  ];
  return {
    period: range.label,
    generatedAt: new Date().toISOString(),
    green: lines.every((l) => l.ok),
    lines,
    byRisk,
    chain,
    headline: `${receipts.length} releases | ${pct}% two-person checked | ${overrides.length} emergency override(s), ${reviewed} reviewed`,
  };
}

/** Everything an auditor needs, in one file. */
export function buildAuditPack(allReceipts, breakGlassLog, scorecard) {
  return {
    format: 'vaultgate-audit-pack/1',
    generatedAt: new Date().toISOString(),
    scorecard,
    howToVerify: [
      'Each receipt.hash = SHA-256 of the receipt WITHOUT its "hash" field, serialised as JSON with object keys sorted alphabetically (no spaces), undefined values dropped.',
      'Receipt #1 has prevHash "GENESIS"; every later receipt.prevHash equals the previous receipt.hash.',
      'Run: node verify-audit-pack.mjs vaultgate-audit-pack.json',
    ],
    receipts: allReceipts,
    breakGlass: breakGlassLog,
  };
}

/** Rovo / MCP search over receipts: free text + optional date range. */
export function searchReceipts(allReceipts, { text, from, to, limit = 25 } = {}) {
  const needle = String(text || '').toLowerCase().trim();
  return allReceipts
    .filter((r) => r.kind !== 'CONFIG_CHANGE' && r.kind !== 'SELF_TEST' && r.kind !== 'REDACTION')
    .filter((r) => (!from || r.approvedAt >= from) && (!to || r.approvedAt <= to))
    .filter((r) => !needle || [r.issueKey, r.summary, r.projectKey, ...(r.evidence?.pages || []).map((p) => p.title)]
      .some((v) => String(v || '').toLowerCase().includes(needle)))
    .slice(-limit)
    .map((r) => ({
      receipt: r.seq,
      issueKey: r.issueKey,
      summary: r.summary,
      approvedAt: r.approvedAt,
      kind: r.kind || 'NORMAL',
      risk: r.risk?.level || null,
      approvers: r.signoffs || [r.approverId],
      authorsAndEditors: r.evidence?.involved || [],
      differentPeople: !(r.evidence?.involved || []).some((id) => (r.signoffs || [r.approverId]).includes(id)),
      fingerprint: r.hash,
    }));
}

/* ------------------------- Confluence publishing ------------------------- */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Confluence storage-format body for the Audit Room page (pure). */
export function auditPageBody(scorecard) {
  const rows = scorecard.lines.map((l) => `<tr><td>${esc(l.label)}</td><td><strong>${esc(l.value)}</strong></td>`
    + `<td><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${l.ok ? 'Green' : 'Red'}</ac:parameter>`
    + `<ac:parameter ac:name="title">${l.ok ? 'OK' : 'CHECK'}</ac:parameter></ac:structured-macro></td></tr>`).join('');
  const risk = Object.entries(scorecard.byRisk).map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  return `<h2>${esc(scorecard.period)} — ${scorecard.green ? '✅ All controls green' : '❌ Needs attention'}</h2>`
    + `<p>${esc(scorecard.headline)}</p>`
    + `<table><tbody><tr><th>Control</th><th>Result</th><th>Status</th></tr>${rows}</tbody></table>`
    + `<h3>Releases by risk</h3><table><tbody><tr><th>Risk</th><th>Releases</th></tr>${risk}</tbody></table>`
    + '<h3>Audit pack</h3><p>The attached <code>vaultgate-audit-pack.json</code> holds every receipt. '
    + 'Auditors can verify it offline with <code>verify-audit-pack.mjs</code> — no Atlassian access needed.</p>'
    + `<p><em>Generated by VaultGate at ${esc(scorecard.generatedAt)}.</em></p>`;
}

async function confluenceJson(res, what) {
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Create or update the "VaultGate Audit Room" page and attach the pack. */
/**
 * Create a Confluence page in `spaceKey`, or update the one we created before
 * (its id is remembered in KVS under `storeKey`). Shared by the Audit Room
 * (F9), the auditor sample pack (F24) and the weekly summary (F27).
 */
export async function upsertPage(spaceKey, storeKey, title, storageValue, versionMessage) {
  if (!spaceKey) throw new Error('Set the Audit Room Confluence space key in Settings first.');
  const spaces = await confluenceJson(await asApp().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`), 'Finding the space');
  const space = spaces.results?.[0];
  if (!space) throw new Error(`Confluence space ${spaceKey} was not found.`);

  const body = { representation: 'storage', value: storageValue };
  const saved = await kvs.get(storeKey);
  let page;
  if (saved?.id) {
    const current = await asApp().requestConfluence(route`/wiki/api/v2/pages/${saved.id}`);
    if (current.ok) {
      const info = await current.json();
      page = await confluenceJson(await asApp().requestConfluence(route`/wiki/api/v2/pages/${saved.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ id: saved.id, status: 'current', title, body, version: { number: info.version.number + 1, message: versionMessage || 'Updated by VaultGate' } }),
      }), `Updating "${title}"`);
    }
  }
  if (!page) {
    page = await confluenceJson(await asApp().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ spaceId: space.id, status: 'current', title, body }),
    }), `Creating "${title}"`);
  }
  const url = page._links?.base && page._links?.webui ? `${page._links.base}${page._links.webui}` : page._links?.webui || null;
  await kvs.set(storeKey, { id: page.id, url, publishedAt: new Date().toISOString() });
  return { pageId: page.id, url };
}

/** Attach (or replace) a JSON file on a page so it can be downloaded. */
export async function attachJson(pageId, fileName, data) {
  try {
    const form = new FormData();
    form.append('file', new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), fileName);
    form.append('minorEdit', 'true');
    const res = await asApp().requestConfluence(route`/wiki/rest/api/content/${pageId}/child/attachment`, {
      method: 'PUT',
      headers: { 'X-Atlassian-Token': 'no-check' },
      body: form,
    });
    if (!res.ok) console.warn(`VaultGate: attaching ${fileName} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    return res.ok;
  } catch (error) {
    console.warn(`VaultGate: attaching ${fileName} failed: ${error.message}`);
    return false;
  }
}

/** Create or update the "VaultGate Audit Room" page and attach the pack. */
export async function publishAuditRoom(spaceKey, scorecard, pack) {
  const page = await upsertPage(spaceKey, 'audit-page', 'VaultGate Audit Room', auditPageBody(scorecard), `Scorecard ${scorecard.period}`);
  const attached = await attachJson(page.pageId, 'vaultgate-audit-pack.json', pack);
  return { ...page, attached };
}

/* ------------------------ F24 auditor sample picker ------------------------ */

/**
 * Pick a fair, REPEATABLE random sample of release receipts, the way an
 * auditor samples 25 changes. The order comes from SHA-256(seed + fingerprint),
 * so anyone with the same seed gets exactly the same sample — the auditor
 * can choose the seed and re-check it themselves. Pure.
 */
export function pickSample(allReceipts, { size = 25, seed = '', tag = '', period = '' } = {}) {
  const range = periodRange(period);
  const pool = allReceipts
    .filter((r) => isReleaseReceipt(r) && inRange(r.approvedAt, range))
    .filter((r) => !tag || (r.ruleTags || []).includes(tag));
  const n = Math.max(1, Math.min(Number(size) || 25, 200));
  const picked = pool
    .map((r) => ({ r, k: sha256(`${seed}|${r.hash}`) }))
    .sort((a, b) => (a.k < b.k ? -1 : 1))
    .slice(0, n)
    .map((x) => x.r)
    .sort((a, b) => a.seq - b.seq);
  return { seed, tag: tag || null, period: range.label, population: pool.length, size: picked.length, receipts: picked };
}

/** Proof pack for just the sample, plus the whole-chain check result. */
export function buildSamplePack(allReceipts, sample) {
  return {
    format: 'vaultgate-sample-pack/1',
    generatedAt: new Date().toISOString(),
    method: `Repeatable random sample: receipts ordered by SHA-256(seed + "|" + receipt.hash), first ${sample.size} of ${sample.population} taken. Seed: "${sample.seed}".`,
    filter: { ruleTag: sample.tag, period: sample.period },
    chain: verifyReceiptList(allReceipts),
    receipts: sample.receipts,
    // The receipt just BEFORE each sampled one, so each prevHash link can be checked in isolation.
    previousReceipts: sample.receipts.map((r) => allReceipts.find((x) => x.seq === r.seq - 1)).filter(Boolean),
  };
}

/** All rule tags present in the chain (for the filter drop-down). */
export function allRuleTags(allReceipts) {
  return [...new Set(allReceipts.flatMap((r) => r.ruleTags || []))].sort();
}
