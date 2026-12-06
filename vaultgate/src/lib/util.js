/**
 * Small, dependency-free helpers shared by the whole backend.
 *
 * Nothing in here talks to Atlassian APIs, which keeps these functions easy
 * to unit test with plain `node --test`.
 */
import { createHash } from 'node:crypto';

/**
 * Turn any JSON-compatible value into a string with object keys sorted.
 *
 * Why: JSON.stringify keeps keys in insertion order, so the same receipt
 * built in a different order would produce a different hash. Sorting keys
 * makes the output "canonical" — the same data always gives the same text,
 * and therefore the same fingerprint.
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/** SHA-256 fingerprint of a string, as lowercase hex. */
export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Fingerprint of any JSON-compatible value (canonicalised first). */
export function hashValue(value) {
  return sha256(stableStringify(value));
}

/** Remove duplicate strings and empty values, keeping first-seen order. */
export function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

/** Zero-pad a sequence number so KVS keys sort in numeric order. */
export function padSeq(seq) {
  return String(seq).padStart(10, '0');
}

/** Whole seconds between two ISO timestamps (b - a). */
export function secondsBetween(isoA, isoB) {
  return Math.round((new Date(isoB).getTime() - new Date(isoA).getTime()) / 1000);
}

/** Whole days between an ISO timestamp and now. */
export function daysSince(iso, now = new Date()) {
  return (now.getTime() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24);
}

/**
 * Extract a Confluence page id from any of the URL / globalId shapes Jira uses
 * for links to Confluence pages. Returns null when no id can be found.
 *
 * Handles:
 *   https://site.atlassian.net/wiki/spaces/KEY/pages/12345/Title
 *   https://site.atlassian.net/wiki/pages/viewpage.action?pageId=12345
 *   appId=...&pageId=12345            (remote link globalId)
 */
export function extractConfluencePageId(text) {
  if (!text || typeof text !== 'string') return null;
  const byPath = text.match(/\/pages\/(\d+)(?:[/?#]|$)/);
  if (byPath) return byPath[1];
  const byParam = text.match(/[?&]pageId=(\d+)/) || text.match(/(?:^|&)pageId=(\d+)/);
  if (byParam) return byParam[1];
  return null;
}

/**
 * Walk an Atlassian Document Format (ADF) tree and collect every URL in it
 * (links, smart cards, embeds). Used to find Confluence pages mentioned in a
 * Jira description.
 */
export function collectAdfUrls(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (node.attrs?.url) found.push(node.attrs.url);
  if (node.attrs?.href) found.push(node.attrs.href);
  for (const mark of node.marks || []) {
    if (mark.attrs?.href) found.push(mark.attrs.href);
  }
  for (const child of node.content || []) collectAdfUrls(child, found);
  return found;
}

/**
 * Convert Confluence "storage format" (XHTML) into readable plain text lines.
 * Good enough for a human-readable before/after diff; it is not a full HTML
 * parser and does not need to be.
 */
export function storageToText(storage) {
  if (!storage) return '';
  return storage
    .replace(/<(br|\/p|\/h[1-6]|\/li|\/tr|\/div|\/blockquote|\/pre)[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * Plain text of an ADF document (Jira descriptions). Used by the pre-check
 * and risk rules to look for words like "rollback" or "payment".
 */
export function adfToText(node) {
  if (!node || typeof node !== 'object') return typeof node === 'string' ? node : '';
  if (node.type === 'text') return node.text || '';
  const inner = (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? `${inner}\n` : inner;
}
