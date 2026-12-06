#!/usr/bin/env node
/**
 * VaultGate audit pack verifier — for auditors, runs OFFLINE.
 *
 *   node verify-audit-pack.mjs vaultgate-audit-pack.json
 *
 * Needs only Node.js (18+). No Atlassian access, no dependencies.
 * Recomputes every receipt's SHA-256 fingerprint and every chain link, and
 * prints the first problem it finds (or "CHAIN INTACT").
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Same canonical JSON as VaultGate: object keys sorted, undefined dropped.
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

const file = process.argv[2];
if (!file) {
  console.error('Usage: node verify-audit-pack.mjs <vaultgate-audit-pack.json>');
  process.exit(2);
}
const pack = JSON.parse(readFileSync(file, 'utf8'));
const receipts = [...pack.receipts].sort((a, b) => a.seq - b.seq);

let prev = 'GENESIS';
for (const [i, r] of receipts.entries()) {
  const { hash, ...body } = r;
  const actual = createHash('sha256').update(stableStringify(body), 'utf8').digest('hex');
  if (r.seq !== i + 1) { console.log(`FAIL: receipt #${i + 1} is missing.`); process.exit(1); }
  if (r.prevHash !== prev) { console.log(`FAIL: receipt #${r.seq} does not link to the receipt before it.`); process.exit(1); }
  if (actual !== hash) { console.log(`FAIL: receipt #${r.seq} (${r.issueKey}) was altered after it was written.`); process.exit(1); }
  prev = hash;
}
console.log(`CHAIN INTACT: ${receipts.length} receipts verified. Head fingerprint ${prev}`);
