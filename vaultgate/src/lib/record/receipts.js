/**
 * F3 — Tamper-proof receipt chain ("like a bank passbook").
 *
 * Every approved release gets a receipt. Each receipt stores the fingerprint
 * (SHA-256 hash) of the receipt before it, and its own fingerprint covers
 * everything inside it — including that previous fingerprint. So:
 *
 *   receipt 1: hash1 = H(data1 + "GENESIS")
 *   receipt 2: hash2 = H(data2 + hash1)
 *   receipt 3: hash3 = H(data3 + hash2)
 *
 * Change one letter in receipt 2 and hash2 no longer matches its contents,
 * and receipt 3's "previous" no longer matches either. `verifyChain` finds
 * the first broken link.
 *
 * Storage layout (Forge KVS):
 *   receipt:<seq>          the receipt itself (seq zero-padded so keys sort)
 *   chain:head             { seq, hash } of the newest receipt
 *   issue-receipts:<key>   [seq, ...] receipts for one Jira ticket
 *   page-index:<pageId>    [issueKey, ...] tickets whose approval covers this page
 *   active                 { [issueKey]: seq } approvals not yet shipped/expired
 *   pending:<issueId>      validator snapshot waiting for the status change (10 min TTL)
 */
import { kvs, WhereConditions } from '@forge/kvs';
import { hashValue, padSeq, unique } from '../rules/util.js';

export const GENESIS = 'GENESIS';

/**
 * Is this receipt a real release approval? Settings changes (F17), BYPASS
 * alarms (an approval that skipped VaultGate) and control self-test runs
 * also live in the chain, but must never be counted as approved releases.
 */
export const NON_RELEASE_KINDS = ['CONFIG_CHANGE', 'BYPASS', 'SELF_TEST', 'REDACTION'];
export function isReleaseReceipt(r) {
  return Boolean(r) && !NON_RELEASE_KINDS.includes(r.kind);
}

/** The part of a receipt that is fingerprinted (everything except `hash`). */
function hashableBody(receipt) {
  const { hash, ...body } = receipt;
  return body;
}

/** Compute the fingerprint a receipt *should* have. Pure — used by tests too. */
export function computeReceiptHash(receipt) {
  return hashValue(hashableBody(receipt));
}

/*
 * Privacy removal (closed Atlassian accounts).
 *
 * When a person closes their Atlassian account, their account id must be
 * removed from VaultGate's storage. Receipts are fingerprinted, so a receipt
 * that is cleaned keeps its ORIGINAL `hash` (later receipts still link to
 * it) and gets a `redaction` note: { recordSeq, bodyHash, at }.
 *
 *   bodyHash   fingerprint of the cleaned contents
 *   recordSeq  the REDACTION receipt, written into the chain BEFORE the
 *              cleanup, that lists { seq, bodyHash } for every cleaned receipt
 *
 * A cleaned receipt is accepted only when its contents match bodyHash AND a
 * REDACTION receipt in the chain vouches for that exact bodyHash. So an
 * official cleanup is visible and checkable, and a secret edit is still
 * caught as tampering.
 */

/** Fingerprint of a cleaned receipt's contents (without `hash` and `redaction`). Pure. */
export function computeRedactedBodyHash(receipt) {
  const { hash, redaction, ...body } = receipt;
  return hashValue(body);
}

/** Does this REDACTION receipt vouch for receipt `seq` with this bodyHash? Pure. */
export function redactionVouches(record, seq, bodyHash) {
  return Boolean(record) && record.kind === 'REDACTION'
    && (record.redacted || []).some((r) => r.seq === seq && r.bodyHash === bodyHash);
}

/**
 * Is a receipt's content genuine? Plain receipts must match their own
 * fingerprint. Cleaned receipts must match their bodyHash, vouched for by
 * the REDACTION receipt given (pass null when it could not be loaded). Pure.
 */
export function receiptContentOk(receipt, redactionRecord = null) {
  if (!receipt) return false;
  if (!receipt.redaction) return computeReceiptHash(receipt) === receipt.hash;
  const { bodyHash, recordSeq } = receipt.redaction;
  return computeRedactedBodyHash(receipt) === bodyHash
    && Boolean(redactionRecord) && redactionRecord.seq === recordSeq && recordSeq > receipt.seq
    && computeReceiptHash(redactionRecord) === redactionRecord.hash
    && redactionVouches(redactionRecord, receipt.seq, bodyHash);
}

/** Same check, loading the REDACTION receipt from storage when needed. */
export async function checkReceiptContent(receipt) {
  const record = receipt?.redaction ? await getReceipt(receipt.redaction.recordSeq) : null;
  return receiptContentOk(receipt, record);
}

/**
 * Check a list of receipts (sorted by seq) and report the first problem.
 * Pure function so it can be unit tested without Forge.
 */
export function verifyReceiptList(receipts) {
  const bySeq = new Map(receipts.map((r) => [r.seq, r]));
  let expectedPrev = GENESIS;
  let expectedSeq = 1;
  for (const receipt of receipts) {
    if (receipt.seq !== expectedSeq) {
      return { ok: false, brokenAt: expectedSeq, reason: `Receipt #${expectedSeq} is missing (found #${receipt.seq} instead). A receipt may have been deleted.` };
    }
    if (receipt.prevHash !== expectedPrev) {
      return { ok: false, brokenAt: receipt.seq, reason: `Receipt #${receipt.seq} does not point to the real receipt before it. The chain was altered.` };
    }
    const record = receipt.redaction ? bySeq.get(receipt.redaction.recordSeq) : null;
    if (!receiptContentOk(receipt, record)) {
      return { ok: false, brokenAt: receipt.seq, reason: `Receipt #${receipt.seq} (${receipt.issueKey}) was changed after it was written. Its contents no longer match its fingerprint.` };
    }
    expectedPrev = receipt.hash;
    expectedSeq += 1;
  }
  return { ok: true, count: receipts.length, headHash: expectedPrev };
}

/** Load every receipt in order (follows KVS pagination). */
export async function loadAllReceipts() {
  const all = [];
  let cursor;
  for (let guard = 0; guard < 200; guard += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith('receipt:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    all.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
    if (!cursor) break;
  }
  return all.sort((a, b) => a.seq - b.seq);
}

/** Verify the whole chain, and also that the stored head matches the last receipt. */
export async function verifyChain() {
  const receipts = await loadAllReceipts();
  const result = verifyReceiptList(receipts);
  if (!result.ok) return { ...result, count: receipts.length };
  let head = await kvs.get('chain:head');
  // A head that is merely BEHIND a correctly linked chain (an approval whose
  // head update had not landed yet) is moved forward. A head AHEAD of the
  // receipts, or pointing at a different fingerprint, still means receipts
  // were removed or changed.
  const atHead = head && receipts[head.seq - 1];
  if (head && head.seq < receipts.length && atHead && atHead.hash === head.hash) {
    head = { seq: receipts.length, hash: result.headHash };
    await kvs.set('chain:head', head);
  }
  if (receipts.length && (!head || head.hash !== result.headHash || head.seq !== receipts.length)) {
    return { ok: false, brokenAt: head?.seq, count: receipts.length, reason: 'The chain head does not match the newest receipt. Receipts may have been removed from the end.' };
  }
  return { ...result, verifiedAt: new Date().toISOString() };
}

export async function getReceipt(seq) {
  return kvs.get(`receipt:${padSeq(seq)}`);
}

export async function getReceiptsForIssue(issueKey) {
  const seqs = (await kvs.get(`issue-receipts:${issueKey}`)) || [];
  const receipts = await Promise.all(seqs.map((seq) => getReceipt(seq)));
  return receipts.filter(Boolean);
}

/**
 * Append a new receipt to the chain.
 *
 * Race-safe numbering: the receipt's slot (receipt:<seq>) is CLAIMED with a
 * "write only if it does not exist yet" storage write. If two approvals
 * finish at the same instant, only one can claim a number; the other sees
 * the slot taken, catches up to that receipt and retries with the next
 * number, so the chain never forks.
 *
 * The head and the indexes are then written in one transaction. If that
 * second step ever fails, the receipt itself is already safely in the
 * chain, and the next append (or verification) moves the head forward.
 */
const MAX_APPEND_ATTEMPTS = 8;

export async function appendReceipt(data, { trackApproval = true } = {}) {
  let head = (await kvs.get('chain:head')) || { seq: 0, hash: GENESIS };
  let receipt = null;
  for (let attempt = 0; attempt < MAX_APPEND_ATTEMPTS && !receipt; attempt += 1) {
    // Catch up with receipts that exist beyond the stored head (written by
    // an approval that finished a moment ago).
    for (let next = await kvs.get(`receipt:${padSeq(head.seq + 1)}`); next; next = await kvs.get(`receipt:${padSeq(head.seq + 1)}`)) {
      head = { seq: next.seq, hash: next.hash };
    }
    const candidate = { ...data, seq: head.seq + 1, prevHash: head.hash, writtenAt: new Date().toISOString() };
    candidate.hash = computeReceiptHash(candidate);
    try {
      await kvs.set(`receipt:${padSeq(candidate.seq)}`, candidate, { keyPolicy: 'FAIL_IF_EXISTS' });
      receipt = candidate;
    } catch (error) {
      // Slot taken by someone else: loop, catch up and try the next number.
      const holder = await kvs.get(`receipt:${padSeq(candidate.seq)}`);
      if (!holder) throw error; // a real storage error, not a race
    }
  }
  if (!receipt) throw new Error('VaultGate could not number the receipt (too many approvals at the same moment). Please try again.');

  const issueSeqs = (await kvs.get(`issue-receipts:${receipt.issueKey}`)) || [];
  const active = (await kvs.get('active')) || {};
  // Settings-change receipts (F17) are not release approvals: don't track them for drift/expiry.
  if (trackApproval) active[receipt.issueKey] = receipt.seq;

  const pageIds = unique((receipt.evidence?.pages || []).filter((p) => p.ok).map((p) => p.id));
  const pageIndexes = await Promise.all(pageIds.map(async (id) => ({ id, list: (await kvs.get(`page-index:${id}`)) || [] })));

  // Never move the head backwards (another approval may already be ahead).
  const currentHead = (await kvs.get('chain:head')) || { seq: 0 };
  let tx = kvs.transact()
    .set(`issue-receipts:${receipt.issueKey}`, [...issueSeqs, receipt.seq])
    .set('active', active);
  if (receipt.seq > currentHead.seq) tx = tx.set('chain:head', { seq: receipt.seq, hash: receipt.hash });
  // KVS transactions allow 25 operations; we use 3 + one per page (max 15 pages).
  for (const { id, list } of pageIndexes) {
    tx = tx.set(`page-index:${id}`, unique([...list, receipt.issueKey]));
  }
  await tx.execute();
  return receipt;
}

/** Mark an approval as no longer active (shipped or expired). */
export async function deactivate(issueKey) {
  const active = (await kvs.get('active')) || {};
  if (!(issueKey in active)) return;
  delete active[issueKey];
  await kvs.set('active', active);
}

export async function getActive() {
  return (await kvs.get('active')) || {};
}

/** Pending validator snapshot — bridges "validator said yes" and "status changed". */
export async function savePending(issueId, snapshot) {
  await kvs.set(`pending:${issueId}`, snapshot, { ttl: { unit: 'MINUTES', value: 10 } });
}

export async function takePending(issueId) {
  const pending = await kvs.get(`pending:${issueId}`);
  if (pending) await kvs.delete(`pending:${issueId}`);
  return pending;
}

/**
 * Hard lock "no approval without a receipt": read the snapshot WITHOUT
 * deleting it, write the receipt, and only then clear it. If writing the
 * receipt fails, the snapshot is still there for the retry.
 */
export async function peekPending(issueId) {
  return kvs.get(`pending:${issueId}`);
}
export async function clearPending(issueId) {
  await kvs.delete(`pending:${issueId}`);
}

/**
 * Statuses that VaultGate guards: every target status of a transition the
 * validator has ever been asked about. A ticket arriving in one of these
 * WITHOUT a validator snapshot skipped VaultGate (bypass detector).
 */
export async function markGuardedStatus(statusId) {
  if (!statusId) return;
  const id = String(statusId);
  const list = (await kvs.get('guarded-statuses')) || [];
  if (!list.includes(id)) await kvs.set('guarded-statuses', [...list, id]);
}
export async function getGuardedStatuses() {
  return (await kvs.get('guarded-statuses')) || [];
}

/* ------------------------------------------------------------------ */
/* Demo-only helpers (admin page, only when demoMode is on).           */
/* ------------------------------------------------------------------ */

/**
 * Simulate an insider secretly editing an old receipt (changes the approver
 * name) WITHOUT recomputing hashes — exactly what a real tamper would look
 * like. The original is kept so it can be restored.
 */
export async function demoTamper(seq) {
  const receipt = await getReceipt(seq);
  if (!receipt) throw new Error(`Receipt #${seq} not found.`);
  await kvs.set(`demo-original:${padSeq(seq)}`, receipt);
  await kvs.set(`receipt:${padSeq(seq)}`, { ...receipt, approverId: 'tampered-account', tamperedForDemo: true });
}

export async function demoRestore(seq) {
  const original = await kvs.get(`demo-original:${padSeq(seq)}`);
  if (!original) throw new Error(`No saved original for receipt #${seq}.`);
  await kvs.set(`receipt:${padSeq(seq)}`, original);
  await kvs.delete(`demo-original:${padSeq(seq)}`);
}
