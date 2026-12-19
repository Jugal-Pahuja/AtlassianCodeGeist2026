import { test, mock, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createKvs, WhereConditions } from './fakes.js';

const kvs = createKvs();
const CLOSED = '557058:11111111-2222-3333-4444-555555555555';
const ACTIVE = '5be24ad8b1653240376955d2';
const OTHER = '557058:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let reported = [];
let closedIds = new Set([CLOSED]);

mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions } });
mock.module('@forge/api', {
  namedExports: {
    privacy: {
      reportPersonalData: async (accounts) => {
        reported.push(accounts.map((a) => a.accountId));
        return accounts.filter((a) => closedIds.has(a.accountId)).map((a) => ({ accountId: a.accountId, status: 'closed' }));
      },
    },
  },
});

let appendReceipt; let verifyChain; let loadAllReceipts; let checkReceiptContent;
let runPrivacyCheck; let collectAccountIds; let scrub;

before(async () => {
  ({ appendReceipt, verifyChain, loadAllReceipts, checkReceiptContent } = await import('../src/lib/record/receipts.js'));
  ({ runPrivacyCheck, collectAccountIds, scrub } = await import('../src/lib/record/privacy.js'));
});

beforeEach(() => {
  kvs.store.clear();
  reported = [];
  closedIds = new Set([CLOSED]);
});

async function seed() {
  await appendReceipt({ kind: 'NORMAL', issueKey: 'PAY-1', approverId: ACTIVE, ownerId: CLOSED, signoffs: [ACTIVE], evidence: { involved: [CLOSED], pages: [], issues: [] }, reviews: { [CLOSED]: { note: 'ok' } }, approvedCommit: 'a'.repeat(24) });
  await appendReceipt({ kind: 'NORMAL', issueKey: 'PAY-2', approverId: OTHER, ownerId: ACTIVE, signoffs: [OTHER], evidence: { involved: [ACTIVE], pages: [], issues: [] } });
  await appendReceipt({ kind: 'NORMAL', issueKey: 'PAY-3', approverId: CLOSED, ownerId: OTHER, signoffs: [CLOSED], evidence: { involved: [OTHER], pages: [], issues: [] } });
  await kvs.set(`review:PAY-1:${CLOSED}`, { accountId: CLOSED, seconds: 40 });
  await kvs.set('block-log', [{ issueKey: 'PAY-9', who: CLOSED, text: `Blocked ${CLOSED}` }]);
}

test('finds account ids in values and keys, but not commit ids', () => {
  const ids = collectAccountIds({ a: CLOSED, list: [ACTIVE], map: { [OTHER]: 1 }, approvedCommit: 'b'.repeat(24), hash: 'c'.repeat(24), text: 'hello' });
  assert.deepEqual([...ids].sort(), [ACTIVE, CLOSED, OTHER].sort());
});

test('scrub replaces ids in strings and object keys', () => {
  const map = new Map([[CLOSED, 'closed-account-1']]);
  assert.deepEqual(scrub({ who: CLOSED, [CLOSED]: [`by ${CLOSED}`], keep: ACTIVE }, map),
    { who: 'closed-account-1', 'closed-account-1': ['by closed-account-1'], keep: ACTIVE });
});

test('closed account is removed everywhere and the chain still verifies', async () => {
  await seed();
  const result = await runPrivacyCheck(new Date('2026-12-20T00:00:00Z'));
  assert.equal(result.closed, 1);
  assert.equal(result.receiptsCleaned, 2);

  const everything = JSON.stringify([...kvs.store.entries()]);
  assert.equal(everything.includes(CLOSED), false, 'closed id must be gone from all storage');
  assert.ok(everything.includes(ACTIVE), 'other people stay');
  assert.ok(kvs.store.has('review:PAY-1:closed-account-1'), 'id-keyed records are moved, not lost');

  const chain = await verifyChain();
  assert.equal(chain.ok, true, chain.reason);
  const receipts = await loadAllReceipts();
  assert.equal(receipts.length, 4);
  assert.equal(receipts[3].kind, 'REDACTION');
  assert.equal(receipts[0].approvedCommit, 'a'.repeat(24), 'commit ids are never touched');
  for (const r of receipts) assert.equal(await checkReceiptContent(r), true);
});

test('a secret edit to a cleaned receipt is still caught', async () => {
  await seed();
  await runPrivacyCheck();
  const key = 'receipt:0000000001';
  const r = kvs.store.get(key);
  kvs.store.set(key, { ...r, approverId: 'mallory' });
  const chain = await verifyChain();
  assert.equal(chain.ok, false);
  assert.equal(chain.brokenAt, 1);
  assert.equal(await checkReceiptContent(kvs.store.get(key)), false);
});

test('a fake redaction note without a REDACTION record is caught', async () => {
  await seed();
  const key = 'receipt:0000000002';
  const r = kvs.store.get(key);
  const { hash, ...body } = r;
  const forged = { ...body, approverId: 'mallory', hash };
  const { computeRedactedBodyHash } = await import('../src/lib/record/receipts.js');
  forged.redaction = { recordSeq: 3, bodyHash: computeRedactedBodyHash(forged), at: 'x' };
  kvs.store.set(key, forged);
  assert.equal((await verifyChain()).ok, false);
});

test('running again does nothing and never reports placeholders', async () => {
  await seed();
  await runPrivacyCheck();
  reported = [];
  const second = await runPrivacyCheck();
  assert.equal(second.closed, 0);
  assert.equal(reported.flat().some((id) => id.startsWith('closed-account')), false);
  assert.equal((await loadAllReceipts()).length, 4, 'no extra REDACTION record');
  assert.equal((await verifyChain()).ok, true);
});

test('a second closed account later re-cleans an already cleaned receipt', async () => {
  await seed();
  await runPrivacyCheck();
  closedIds = new Set([ACTIVE]);
  const result = await runPrivacyCheck();
  assert.equal(result.closed, 1);
  const chain = await verifyChain();
  assert.equal(chain.ok, true, chain.reason);
  assert.equal(JSON.stringify([...kvs.store.entries()]).includes(ACTIVE), false);
  assert.equal((await loadAllReceipts()).filter((r) => r.kind === 'REDACTION').length, 2);
});

test('nothing closed: nothing changes', async () => {
  await seed();
  closedIds = new Set();
  const before = JSON.stringify([...kvs.store.entries()]);
  const result = await runPrivacyCheck();
  assert.equal(result.closed, 0);
  const after = JSON.stringify([...kvs.store.entries()].filter(([k]) => !k.startsWith('privacy:')));
  assert.equal(after, before);
});

test('a broken chain is left alone for a person to look at', async () => {
  await seed();
  const r = kvs.store.get('receipt:0000000002');
  kvs.store.set('receipt:0000000002', { ...r, approverId: 'mallory' });
  await assert.rejects(runPrivacyCheck(), /chain is broken/);
});
