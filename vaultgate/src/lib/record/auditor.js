/**
 * Auditor Autopilot — answers an auditor's request list in one click.
 *
 * Every year auditors send a "PBC list" (Provided By Client): dozens of
 * requests like "show approval evidence for every Payments change in Q3".
 * Teams normally spend weeks collecting screenshots. Here the auditor pastes
 * the list as CSV and VaultGate answers each line from the tamper-proof
 * receipt chain.
 *
 * Zero-hallucination rules:
 *   - The CSV is parsed by fixed rules. A row that can't be understood is
 *     marked INVALID with the reason. It is never guessed or "fixed".
 *   - Matching is a plain filter over receipts (text, quarter, rule tag,
 *     project). No AI anywhere in this file.
 *   - "No evidence" is a GAP, never an OK. An answer is OK only when at
 *     least one receipt matched AND every control passed on every one.
 *   - Every answer lists the exact receipt numbers it relied on, and the
 *     pack contains the WHOLE chain so an auditor can re-verify it offline
 *     with tools/verify-audit-pack.mjs.
 *
 * CSV format (header row required, column order free, case-insensitive):
 *   id, keyword, period, tag, project
 *   - id       required, the auditor's own reference (e.g. PBC-07)
 *   - keyword  words to find in the ticket key, summary, linked doc titles
 *              or labels (e.g. "loan calculator"); may be empty
 *   - period   a quarter like 2026-Q3; may be empty for all time
 *   - tag      a rule tag like "PCI-DSS 6.4.2"; may be empty
 *   - project  a Jira project key like PAY; may be empty
 *   At least one of keyword / period / tag / project must be filled, so a
 *   row can never silently mean "everything".
 *
 * Everything here is PURE.
 */
import { periodRange } from './audit.js';
import { verifyReceiptList } from './receipts.js';
import { sha256, stableStringify } from '../rules/util.js';
import { CONTROLS, FRAMEWORK_NOTE } from '../rules/controls.js';

export const MAX_ROWS = 200;
const COLUMNS = ['id', 'keyword', 'period', 'tag', 'project'];

/* ------------------------------- parsing ------------------------------- */

/** Split CSV text into rows of cells. Handles "quoted, cells" and "" escapes. */
export function splitCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') { quoted = false; } else { cell += ch; }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

/**
 * Parse an auditor request list. Returns
 *   { ok, error, requests: [{ line, id, keyword, period, tag, project, invalid }] }
 * `ok` is false only when the WHOLE file is unusable (no header, too big).
 */
export function parseRequests(text) {
  const rows = splitCsv(text);
  if (!rows.length) return { ok: false, error: 'The request list is empty.', requests: [] };
  const header = rows[0].map((h) => h.toLowerCase());
  if (!header.includes('id')) {
    return { ok: false, error: `The first row must be a header with an "id" column. Allowed columns: ${COLUMNS.join(', ')}.`, requests: [] };
  }
  const unknown = header.filter((h) => !COLUMNS.includes(h));
  if (unknown.length) {
    return { ok: false, error: `Unknown column(s): ${unknown.join(', ')}. Allowed columns: ${COLUMNS.join(', ')}.`, requests: [] };
  }
  if (rows.length - 1 > MAX_ROWS) {
    return { ok: false, error: `Too many requests (${rows.length - 1}). The limit is ${MAX_ROWS} per list.`, requests: [] };
  }

  const seen = new Set();
  const requests = rows.slice(1).map((cells, i) => {
    const get = (name) => (header.indexOf(name) >= 0 ? cells[header.indexOf(name)] || '' : '');
    const req = {
      line: i + 2,
      id: get('id'),
      keyword: get('keyword'),
      period: get('period').toUpperCase(),
      tag: get('tag'),
      project: get('project').toUpperCase(),
      invalid: null,
    };
    if (cells.length > header.length) req.invalid = `Row has ${cells.length} cells but the header has ${header.length}.`;
    else if (!req.id) req.invalid = 'Missing id.';
    else if (seen.has(req.id)) req.invalid = `Duplicate id "${req.id}".`;
    else if (req.period && !/^\d{4}-Q[1-4]$/.test(req.period)) req.invalid = `Period "${req.period}" must look like 2026-Q3.`;
    else if (req.project && !/^[A-Z][A-Z0-9_]{0,19}$/.test(req.project)) req.invalid = `Project "${req.project}" is not a valid Jira project key.`;
    else if (!req.keyword && !req.period && !req.tag && !req.project) req.invalid = 'Fill at least one of keyword, period, tag or project.';
    if (req.id) seen.add(req.id);
    return req;
  });
  return { ok: true, error: null, requests };
}

/* ------------------------------- matching ------------------------------- */

const lower = (s) => String(s || '').toLowerCase();

/** Does a receipt match one request? Pure. */
export function matchesRequest(r, req) {
  if (r.kind === 'CONFIG_CHANGE' || r.kind === 'SELF_TEST' || r.kind === 'REDACTION') return false;
  if (req.project && r.projectKey !== req.project) return false;
  if (req.period) {
    const range = periodRange(req.period);
    if (!(r.approvedAt >= range.from && r.approvedAt < range.to)) return false;
  }
  if (req.tag && !(r.ruleTags || []).some((t) => lower(t) === lower(req.tag))) return false;
  if (req.keyword) {
    const needle = lower(req.keyword);
    const haystack = [r.issueKey, r.summary, ...(r.tags || []), ...(r.evidence?.pages || []).map((p) => p.title)].map(lower);
    if (!haystack.some((h) => h.includes(needle))) return false;
  }
  return true;
}

/**
 * Run every control on one receipt. Each control is a plain yes/no with the
 * reason. Pure.
 *   chain        the receipt's fingerprint and link are intact
 *   independent  no approver created, edited or owns anything in the chain
 *   noBypass     the approval went through VaultGate (not a BYPASS record)
 *   overrideReviewed  emergency override, if any, was reviewed
 *   unchanged    nothing was edited after approval (no DRIFT / MISMATCH)
 *   enforced     not approved in watch-only mode over a would-be block
 */
export function receiptControls(r, { brokenFrom, breakGlassLog, states }) {
  const signers = r.signoffs || [r.approverId];
  const involved = r.evidence?.involved || [];
  const conflicted = signers.filter((id) => involved.includes(id));
  const override = r.kind === 'BREAK_GLASS'
    ? breakGlassLog.find((e) => e.receiptSeq === r.seq || (e.issueKey === r.issueKey && e.reviewKey === r.breakGlass?.reviewKey))
    : null;
  const state = states[r.issueKey];
  const laterState = state && state.receiptSeq === r.seq ? state.state : null;
  return [
    { id: 'chain', control: 'VG-LOG-1', ok: brokenFrom === null || r.seq < brokenFrom, text: brokenFrom === null || r.seq < brokenFrom ? 'Receipt intact' : 'Receipt chain broken at or before this receipt' },
    { id: 'noBypass', control: 'VG-LOG-2', ok: r.kind !== 'BYPASS', text: r.kind === 'BYPASS' ? 'Approved WITHOUT the VaultGate check' : 'Went through the VaultGate check' },
    { id: 'independent', control: 'VG-SOD-1', ok: r.kind === 'BYPASS' ? false : conflicted.length === 0, text: conflicted.length ? `${conflicted.length} approver(s) also worked on it` : 'Approvers independent of the work' },
    { id: 'overrideReviewed', control: 'VG-EMERG-1', ok: r.kind !== 'BREAK_GLASS' || Boolean(override?.reviewedAt), text: r.kind !== 'BREAK_GLASS' ? 'No emergency override' : override?.reviewedAt ? 'Emergency override reviewed' : 'Emergency override NOT reviewed' },
    { id: 'unchanged', control: 'VG-DRIFT-1', ok: !['DRIFT', 'MISMATCH'].includes(laterState), text: laterState === 'DRIFT' ? 'Changed after approval' : laterState === 'MISMATCH' ? 'Shipped code differs from approved code' : 'Not changed after approval' },
    { id: 'codeReview', control: 'VG-CODE-1', ok: !(r.evidence?.code?.findings || []).length, text: (r.evidence?.code?.findings || []).length ? `Code review not independent: ${r.evidence.code.findings.map((f) => f.text).join(' ')}` : 'No code-review problem recorded' },
    { id: 'enforced', control: 'VG-SOD-1', ok: !r.watchOnlyBlock, text: r.watchOnlyBlock ? `Watch-only: would have been blocked (${r.watchOnlyBlock.reason})` : 'Rules enforced' },
  ];
}

/**
 * Answer every request. Returns { answers, chain, totals }.
 * Status per request:
 *   INVALID    the row itself could not be understood
 *   GAP        no receipt matched: VaultGate has NO evidence for it
 *   EXCEPTION    evidence found, but at least one control failed
 *   NOT_CHECKED  evidence found and no control failed, but part of a release
 *                could not be read when it was approved, so it was not
 *                fully checked (different from "clean")
 *   OK           evidence found and every control passed on every receipt
 */
export function answerRequests(requests, allReceipts, { breakGlassLog = [], states = {} } = {}) {
  const chain = verifyReceiptList(allReceipts);
  const brokenFrom = chain.ok ? null : chain.brokenAt;
  const answers = requests.map((req) => {
    if (req.invalid) return { ...req, status: 'INVALID', receipts: [], note: req.invalid };
    const matched = allReceipts.filter((r) => matchesRequest(r, req));
    if (!matched.length) {
      return { ...req, status: 'GAP', receipts: [], note: 'No VaultGate receipt matches this request. VaultGate has no evidence for it; it must be investigated manually.' };
    }
    const rows = matched.map((r) => {
      const controls = receiptControls(r, { brokenFrom, breakGlassLog, states });
      return {
        seq: r.seq,
        issueKey: r.issueKey,
        summary: r.summary,
        approvedAt: r.approvedAt,
        approvers: r.signoffs || [r.approverId],
        fingerprint: r.hash,
        // Failed controls, with their control id (e.g. "VG-SOD-1: ...").
        failed: controls.filter((c) => !c.ok).map((c) => `${c.control}: ${c.text}`),
        failedControls: [...new Set(controls.filter((c) => !c.ok).map((c) => c.control))],
        // Parts of the release that could not be read when it was approved.
        notChecked: [
          ...(r.evidence?.unchecked || []).map((u) => `${u.kind} ${u.ref}: ${u.reason}`),
          ...(r.evidence?.pages || []).filter((pg) => pg.ok === false && !(r.evidence?.unchecked || []).some((u) => u.kind === 'page' && String(u.ref) === String(pg.id))).map((pg) => `page ${pg.id}: could not be read`),
        ],
        // Review Room observations: shown to the auditor, but they do not
        // turn the answer into an exception on their own.
        observations: (r.reviewObservations || []).map((o) => o.text),
        controls,
      };
    });
    const exceptions = rows.filter((x) => x.failed.length);
    const partial = rows.filter((x) => !x.failed.length && x.notChecked.length);
    const observed = rows.filter((x) => x.observations.length).length;
    const obsNote = observed ? ` ${observed} release(s) have review observations.` : '';
    let status = 'OK';
    let note = `${rows.length} release(s) found; every control passed.`;
    if (exceptions.length) {
      status = 'EXCEPTION';
      note = `${exceptions.length} of ${rows.length} release(s) failed a control.`;
    } else if (partial.length) {
      status = 'NOT_CHECKED';
      note = `${partial.length} of ${rows.length} release(s) could not be fully checked (part of the release was unreadable when it was approved). Not the same as clean.`;
    }
    return { ...req, status, receipts: rows, note: note + obsNote };
  });
  const totals = { OK: 0, EXCEPTION: 0, NOT_CHECKED: 0, GAP: 0, INVALID: 0 };
  for (const a of answers) totals[a.status] += 1;
  return { answers, chain, totals };
}

/**
 * The downloadable pack: every answer plus the WHOLE receipt chain (so the
 * offline verifier can check it), sealed with a fingerprint of its content.
 */
export function buildRequestPack(name, result, allReceipts, generatedAt = new Date().toISOString()) {
  const body = {
    format: 'vaultgate-audit-pack/1',
    kind: 'auditor-request-response',
    name,
    generatedAt,
    totals: result.totals,
    chain: result.chain,
    answers: result.answers.map(({ controls, ...a }) => a),
    howToVerify: [
      'Run: node verify-audit-pack.mjs <this file>  (recomputes every receipt fingerprint and chain link, offline).',
      'Each answer lists the receipt numbers (seq) it relied on; look them up in "receipts".',
      'packFingerprint = SHA-256 of this file without the packFingerprint field (keys sorted, no spaces).',
    ],
    receipts: allReceipts,
  };
  return { ...body, packFingerprint: sha256(stableStringify(body)) };
}

/* ---------------------------- Confluence page ---------------------------- */

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STATUS_COLOUR = { OK: 'Green', EXCEPTION: 'Red', NOT_CHECKED: 'Yellow', GAP: 'Yellow', INVALID: 'Grey' };

// The controls every answer is tested against, for the response page.
const TESTED = ['VG-SOD-1', 'VG-CODE-1', 'VG-DRIFT-1', 'VG-EMERG-1', 'VG-LOG-1', 'VG-LOG-2'];
const CONTROL_ROWS_FOR = (esc2) => TESTED.map((id) => `<tr><td>${esc2(id)} ${esc2(CONTROLS[id].name)}</td><td>${esc2(CONTROLS[id].what)}</td><td>${esc2(CONTROLS[id].refs.join('; '))}</td></tr>`).join('');

/** Confluence storage-format body for the response page. Pure. */
export function requestPageBody(name, result, packFingerprint) {
  const lozenge = (s) => `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${STATUS_COLOUR[s]}</ac:parameter><ac:parameter ac:name="title">${s}</ac:parameter></ac:structured-macro>`;
  const rows = result.answers.map((a) => `<tr><td>${esc(a.id)}</td><td>${lozenge(a.status)}</td>`
    + `<td>${esc([a.keyword, a.period, a.tag, a.project].filter(Boolean).join(' · '))}</td>`
    + `<td>${esc(a.receipts.map((r) => `#${r.seq} ${r.issueKey}`).join(', ') || '—')}</td>`
    + `<td>${esc(a.note)}${a.receipts.some((r) => r.failed.length) ? `<br/>${esc(a.receipts.filter((r) => r.failed.length).map((r) => `#${r.seq}: ${r.failed.join('; ')}`).join(' | '))}` : ''}</td></tr>`).join('');
  const t = result.totals;
  return [
    `<p><strong>${esc(name)}</strong>. Answered by VaultGate from the tamper-proof receipt chain using fixed rules (no AI).</p>`,
    `<p>${t.OK} OK · ${t.EXCEPTION} exception(s) · ${t.NOT_CHECKED} not fully checked · ${t.GAP} gap(s) · ${t.INVALID} invalid row(s). Receipt chain: ${result.chain.ok ? 'intact' : `BROKEN at #${esc(result.chain.brokenAt)}`}.</p>`,
    `<p>Pack fingerprint: <code>${esc(packFingerprint)}</code>. The attached JSON can be verified offline.</p>`,
    `<table><tbody><tr><th>Request</th><th>Status</th><th>Asked for</th><th>Evidence (receipts)</th><th>Finding</th></tr>${rows}</tbody></table>`,
    `<h3>Controls tested</h3><table><tbody><tr><th>Control</th><th>What it checks</th><th>Related frameworks</th></tr>${CONTROL_ROWS_FOR(esc)}</tbody></table>`,
    `<p><em>${esc(FRAMEWORK_NOTE)}</em></p>`,
  ].join('');
}
