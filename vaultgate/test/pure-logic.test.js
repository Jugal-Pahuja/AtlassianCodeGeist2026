/**
 * Unit tests for VaultGate's pure logic (no Forge runtime needed).
 * Run with:  npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stableStringify, extractConfluencePageId, collectAdfUrls, storageToText } from '../src/lib/rules/util.js';
import { computeReceiptHash, verifyReceiptList, GENESIS } from '../src/lib/record/receipts.js';
import { evaluate, involvedPeople, blockMessage } from '../src/lib/rules/sod.js';
import { findBuddyRings, findRubberStamps } from '../src/lib/reports/insights.js';

const config = { rubberStampSeconds: 60, buddyMinApprovals: 2, buddyWindowDays: 90 };

/** Build a valid chain of n receipts, the same way appendReceipt does. */
function makeChain(n) {
  const list = [];
  let prev = GENESIS;
  for (let seq = 1; seq <= n; seq += 1) {
    const r = { seq, issueKey: `REL-${seq}`, approverId: 'a', prevHash: prev, evidence: { pages: [] } };
    r.hash = computeReceiptHash(r);
    list.push(r);
    prev = r.hash;
  }
  return list;
}

test('stableStringify ignores key order', () => {
  assert.equal(stableStringify({ b: 1, a: [2, { d: 1, c: 2 }] }), stableStringify({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test('extracts Confluence page ids from all link shapes', () => {
  assert.equal(extractConfluencePageId('https://x.atlassian.net/wiki/spaces/RISK/pages/98765/Payment+Spec'), '98765');
  assert.equal(extractConfluencePageId('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=555'), '555');
  assert.equal(extractConfluencePageId('appId=abc&pageId=42'), '42');
  assert.equal(extractConfluencePageId('https://example.com/nothing'), null);
});

test('finds URLs inside an ADF description', () => {
  const adfDoc = { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'inlineCard', attrs: { url: 'https://x/wiki/spaces/A/pages/1/T' } },
    { type: 'text', text: 'spec', marks: [{ type: 'link', attrs: { href: 'https://x/wiki/spaces/A/pages/2' } }] },
  ] }] };
  assert.deepEqual(collectAdfUrls(adfDoc), ['https://x/wiki/spaces/A/pages/1/T', 'https://x/wiki/spaces/A/pages/2']);
});

test('storage format becomes readable lines', () => {
  assert.equal(storageToText('<h1>Limits</h1><p>Max &amp; min: 5</p><ul><li>No retries</li></ul>'), 'Limits\nMax & min: 5\nNo retries');
});

test('an untouched chain verifies', () => {
  assert.deepEqual(verifyReceiptList(makeChain(5)).ok, true);
});

test('editing an old receipt is detected at that receipt', () => {
  const chain = makeChain(5);
  chain[2] = { ...chain[2], approverId: 'mallory' };
  const result = verifyReceiptList(chain);
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 3);
});

test('re-hashing a tampered receipt still breaks the next link', () => {
  const chain = makeChain(5);
  const forged = { ...chain[1], approverId: 'mallory' };
  forged.hash = computeReceiptHash(forged);
  chain[1] = forged;
  const result = verifyReceiptList(chain);
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 3);
});

test('deleting a receipt is detected', () => {
  const chain = makeChain(4);
  chain.splice(1, 1);
  assert.equal(verifyReceiptList(chain).ok, false);
});

const evidence = {
  root: { key: 'REL-1', status: 'Ready for approval' },
  statusEnteredAt: '2026-12-01T10:00:00.000Z',
  warnings: [],
  involvement: [
    { accountId: 'priya', kind: 'edited', label: 'edited the linked doc "Payment spec" (v2)', hop: 0, ref: '11', refType: 'page' },
    { accountId: 'dev', kind: 'created', label: 'created this ticket', hop: 0, ref: 'REL-1', refType: 'issue' },
    { accountId: 'lead', kind: 'created', label: 'created parent EPIC-1', hop: 1, ref: 'EPIC-1', refType: 'issue' },
  ],
};

test('blocks an approver who edited the linked spec', () => {
  const d = evaluate(evidence, 'priya', config, new Date('2026-12-02T00:00:00Z'));
  assert.equal(d.allowed, false);
  assert.match(d.violations[0].detail, /You edited the linked doc/);
  assert.match(blockMessage(d), /VaultGate blocked this approval/);
});

test('blocks hidden involvement one step back', () => {
  const d = evaluate(evidence, 'lead', config, new Date('2026-12-02T00:00:00Z'));
  assert.equal(d.allowed, false);
  assert.equal(d.violations[0].hop, 1);
});

test('allows an independent approver', () => {
  const d = evaluate(evidence, 'rahul', config, new Date('2026-12-02T00:00:00Z'));
  assert.equal(d.allowed, true);
  assert.equal(d.warnings.length, 0);
});

test('flags a rubber-stamp approval', () => {
  const d = evaluate(evidence, 'rahul', config, new Date('2026-12-01T10:00:20.000Z'));
  assert.equal(d.allowed, true);
  assert.equal(d.warnings[0].rule, 'RS-1');
  assert.equal(d.warnings[0].seconds, 20);
});

test('groups involvement per person, closest first', () => {
  const people = involvedPeople(evidence);
  assert.equal(people.length, 3);
  assert.equal(people[people.length - 1].accountId, 'lead');
});

test('detects a buddy ring and ignores one-way approvals', () => {
  const now = new Date('2026-12-02T00:00:00Z');
  const at = '2026-11-20T00:00:00Z';
  const receipts = [
    { issueKey: 'R1', approverId: 'a', ownerId: 'b', approvedAt: at },
    { issueKey: 'R2', approverId: 'a', ownerId: 'b', approvedAt: at },
    { issueKey: 'R3', approverId: 'b', ownerId: 'a', approvedAt: at },
    { issueKey: 'R4', approverId: 'b', ownerId: 'a', approvedAt: at },
    { issueKey: 'R5', approverId: 'c', ownerId: 'a', approvedAt: at },
  ];
  const rings = findBuddyRings(receipts, config, now);
  assert.equal(rings.length, 1);
  assert.deepEqual([rings[0].a, rings[0].b].sort(), ['a', 'b']);
});

test('lists rubber stamps from receipts', () => {
  const list = findRubberStamps([{ seq: 1, issueKey: 'R1', approverId: 'x', warnings: [{ rule: 'RS-1', seconds: 9 }] }, { seq: 2, warnings: [] }]);
  assert.equal(list.length, 1);
  assert.equal(list[0].seconds, 9);
});
