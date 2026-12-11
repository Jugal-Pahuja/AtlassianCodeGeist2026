/**
 * F27 — Leadership risk board + weekly summary.
 *
 * For the security chief (CISO): which teams (Jira projects) and which
 * banking systems have the most blocks, emergency overrides, changes after
 * approval and "shipped code != approved code" events, shown as a heat map.
 *
 * Every Monday a scheduled job writes a short plain-English summary to a
 * Confluence page. The text is built by fixed rules (no Forge LLM); the Rovo
 * agent can read the page and discuss it.
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { loadAllReceipts, isReleaseReceipt } from '../record/receipts.js';
import { upsertPage } from '../record/audit.js';

/** All release states (state:<issueKey>). */
export async function loadStates() {
  const states = {};
  let cursor;
  for (let guard = 0; guard < 50; guard += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith('state:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    for (const r of page.results) states[r.key.slice('state:'.length)] = r.value;
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return states;
}

const projectOf = (issueKey) => String(issueKey).split('-')[0];
const areasOf = (receipt) => (receipt.risk?.reasons || []).map((x) => (x.match(/^Touches (.+?) \(/) || [])[1]).filter(Boolean);

/** Heat level from a weighted "trouble" score (pure). */
export function heat(row) {
  const score = row.blocks + row.overrides * 3 + row.drift * 2 + row.mismatches * 5;
  return score === 0 ? 'GREEN' : score <= 3 ? 'YELLOW' : score <= 8 ? 'ORANGE' : 'RED';
}

/** Pure: build the board from raw logs. `since` filters everything by time. */
export function buildBoard({ receipts, blocks, overrides, deploys, states }, since = null) {
  const after = (iso) => !since || (iso && iso >= since);
  const rows = new Map();
  const row = (dimension, name) => {
    const id = `${dimension}:${name}`;
    if (!rows.has(id)) rows.set(id, { dimension, name, releases: 0, blocks: 0, overrides: 0, drift: 0, mismatches: 0 });
    return rows.get(id);
  };
  const releaseAreas = {};
  for (const r of receipts.filter((x) => isReleaseReceipt(x) && after(x.approvedAt))) {
    row('team', projectOf(r.issueKey)).releases += 1;
    releaseAreas[r.issueKey] = areasOf(r);
    for (const a of areasOf(r)) row('system', a).releases += 1;
    if (r.kind === 'BREAK_GLASS') {
      row('team', projectOf(r.issueKey)).overrides += 1;
      for (const a of areasOf(r)) row('system', a).overrides += 1;
    }
  }
  for (const b of blocks.filter((x) => after(x.at))) {
    row('team', b.projectKey || projectOf(b.issueKey)).blocks += 1;
    for (const a of b.areas || []) row('system', a).blocks += 1;
  }
  for (const [issueKey, s] of Object.entries(states)) {
    const driftCount = (s.drift || []).filter((d) => after(d.at)).length;
    if (!driftCount) continue;
    row('team', projectOf(issueKey)).drift += driftCount;
    for (const a of releaseAreas[issueKey] || []) row('system', a).drift += driftCount;
  }
  for (const d of deploys.filter((x) => after(x.at) && (x.verdict === 'MISMATCH' || x.verdict === 'NO_APPROVAL'))) {
    row('team', projectOf(d.issueKey)).mismatches += 1;
  }
  const list = [...rows.values()].map((r) => ({ ...r, heat: heat(r) }));
  const order = { RED: 0, ORANGE: 1, YELLOW: 2, GREEN: 3 };
  list.sort((a, b) => order[a.heat] - order[b.heat] || b.releases - a.releases);
  const reviewedOverrides = overrides.filter((o) => after(o.at) && o.used);
  return {
    since,
    teams: list.filter((r) => r.dimension === 'team'),
    systems: list.filter((r) => r.dimension === 'system'),
    totals: {
      releases: receipts.filter((x) => isReleaseReceipt(x) && after(x.approvedAt)).length,
      blocks: blocks.filter((x) => after(x.at)).length,
      overrides: reviewedOverrides.length,
      overridesReviewed: reviewedOverrides.filter((o) => o.reviewedAt).length,
      reviewHours: reviewedOverrides.filter((o) => o.reviewedAt).map((o) => Math.round((new Date(o.reviewedAt) - new Date(o.at)) / 3600000)),
      drift: list.filter((r) => r.dimension === 'team').reduce((n, r) => n + r.drift, 0),
      mismatches: deploys.filter((x) => after(x.at) && (x.verdict === 'MISMATCH' || x.verdict === 'NO_APPROVAL')).length,
    },
  };
}

/** Pure: the Monday summary sentence(s). */
export function weeklyText(board) {
  const t = board.totals;
  const hours = t.reviewHours.length ? ` (reviewed in ${t.reviewHours.map((h) => `${h}h`).join(', ')})` : '';
  const hot = board.teams.filter((r) => r.heat === 'RED' || r.heat === 'ORANGE').map((r) => r.name);
  return [
    `Last week: ${t.releases} releases, ${t.blocks} blocked, ${t.overrides} emergency override${t.overrides === 1 ? '' : 's'}${hours}, `
      + `${t.drift} change${t.drift === 1 ? '' : 's'} after approval, ${t.mismatches} deploy${t.mismatches === 1 ? '' : 's'} that did not match the approved code.`,
    hot.length ? `Teams needing attention: ${hot.join(', ')}.` : 'No team is in the red.',
    t.overrides > t.overridesReviewed ? `${t.overrides - t.overridesReviewed} emergency override(s) still waiting for review.` : 'All emergency overrides are reviewed.',
  ];
}

export async function loadBoardInputs() {
  return {
    receipts: await loadAllReceipts(),
    blocks: (await kvs.get('block-log')) || [],
    overrides: (await kvs.get('breakglass-log')) || [],
    deploys: (await kvs.get('deploy-log')) || [],
    states: await loadStates(),
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const COLOUR = { GREEN: 'Green', YELLOW: 'Yellow', ORANGE: 'Red', RED: 'Red' };

/** Confluence storage body for the weekly summary page (pure). */
export function weeklyPageBody(board, now = new Date()) {
  const lines = weeklyText(board).map((l) => `<p>${esc(l)}</p>`).join('');
  const rows = board.teams.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.releases}</td><td>${r.blocks}</td><td>${r.overrides}</td><td>${r.drift}</td><td>${r.mismatches}</td>`
    + `<td><ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${COLOUR[r.heat]}</ac:parameter><ac:parameter ac:name="title">${r.heat}</ac:parameter></ac:structured-macro></td></tr>`).join('');
  return `<h2>Week ending ${esc(now.toISOString().slice(0, 10))}</h2>${lines}`
    + `<table><tbody><tr><th>Team</th><th>Releases</th><th>Blocked</th><th>Overrides</th><th>Changed after approval</th><th>Shipped != approved</th><th>Heat</th></tr>${rows}</tbody></table>`
    + '<p><em>Written by VaultGate from the tamper-proof receipt chain. Ask the VaultGate Rovo agent for details.</em></p>';
}

/** Scheduled (weekly) job: write the summary page. */
export async function publishWeekly(config, now = new Date()) {
  if (!config.weeklySummary || !config.auditSpaceKey) return null;
  const since = new Date(now.getTime() - 7 * 86400000).toISOString();
  const board = buildBoard(await loadBoardInputs(), since);
  const page = await upsertPage(config.auditSpaceKey, 'weekly-page', 'VaultGate weekly risk summary', weeklyPageBody(board, now), `Week ending ${now.toISOString().slice(0, 10)}`);
  await kvs.set('weekly-last', { at: now.toISOString(), text: weeklyText(board), url: page.url });
  return { ...page, text: weeklyText(board) };
}
