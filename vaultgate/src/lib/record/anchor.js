/**
 * Chain anchor: an independent witness for the receipt chain.
 *
 * The receipt chain detects any change to a stored receipt. One attack is
 * left: someone with access to VaultGate's own storage could rebuild the
 * WHOLE chain from scratch with new, self-consistent fingerprints. To catch
 * that, VaultGate regularly writes the chain head (number + fingerprint) to a
 * Confluence page. Confluence keeps every version of that page in its own
 * history, outside VaultGate's storage, so a rewritten chain no longer
 * matches what was anchored.
 *
 *   publishAnchor()  verify the chain, then write its head to the page
 *   checkAnchor()    read the page and confirm the anchored receipt still
 *                    exists in the chain with the same fingerprint
 */
import { kvs } from '@forge/kvs';
import { upsertPage } from './audit.js';
import { getPage } from '../atlassian/confluence.js';
import { verifyChain, getReceipt } from './receipts.js';

const STORE_KEY = 'anchor-page';
const MARKER = /VAULTGATE-ANCHOR seq=(\d+) hash=([0-9a-f]{64})/;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Confluence storage body for the anchor page. Pure. */
export function anchorBody({ seq, hash, count, at }) {
  return [
    '<p>VaultGate writes the head of its tamper-proof receipt chain here as an independent witness. ',
    'Confluence keeps every version of this page, so the chain cannot be secretly rebuilt without the history showing it. ',
    'Do not edit this page; VaultGate updates it.</p>',
    `<p>Anchored ${esc(at)}: receipt #${esc(seq)} of ${esc(count)}.</p>`,
    `<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[VAULTGATE-ANCHOR seq=${seq} hash=${hash}]]></ac:plain-text-body></ac:structured-macro>`,
  ].join('');
}

/** Read "seq" and "hash" back from a page body. Pure. */
export function parseAnchor(storage) {
  const m = MARKER.exec(String(storage || ''));
  return m ? { seq: Number(m[1]), hash: m[2] } : null;
}

/** Verify the chain, then anchor its head in Confluence. */
export async function publishAnchor(spaceKey, now = new Date()) {
  const chain = await verifyChain();
  if (!chain.ok) return { ok: false, error: `Not anchored: the receipt chain is broken (${chain.reason}).` };
  const head = await kvs.get('chain:head');
  if (!head?.seq) return { ok: false, error: 'Nothing to anchor yet: the receipt chain is empty.' };
  const at = now.toISOString();
  const page = await upsertPage(spaceKey, STORE_KEY, 'VaultGate chain anchor', anchorBody({ seq: head.seq, hash: head.hash, count: chain.count ?? head.seq, at }), `Anchor #${head.seq}`);
  return { ok: true, seq: head.seq, at, ...page };
}

/**
 * Compare the latest anchor in Confluence with the chain.
 * Returns null when nothing was anchored yet, else
 *   { ok, seq, url, reason }  (ok false = the chain no longer matches)
 */
export async function checkAnchor() {
  const saved = await kvs.get(STORE_KEY);
  if (!saved?.id) return null;
  let anchored;
  try {
    const page = await getPage(saved.id);
    anchored = parseAnchor(page.body?.storage?.value);
  } catch (error) {
    return { ok: false, url: saved.url || null, reason: `The anchor page could not be read (${error.message}).` };
  }
  if (!anchored) return { ok: false, url: saved.url || null, reason: 'The anchor page no longer contains an anchor. It may have been edited.' };
  const receipt = await getReceipt(anchored.seq);
  if (!receipt) return { ok: false, seq: anchored.seq, url: saved.url || null, reason: `Receipt #${anchored.seq}, anchored in Confluence, is missing from the chain.` };
  if (receipt.hash !== anchored.hash) return { ok: false, seq: anchored.seq, url: saved.url || null, reason: `Receipt #${anchored.seq} does not match the fingerprint anchored in Confluence. The chain may have been rebuilt.` };
  return { ok: true, seq: anchored.seq, at: saved.publishedAt, url: saved.url || null };
}
