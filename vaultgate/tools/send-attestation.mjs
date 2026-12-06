#!/usr/bin/env node
/**
 * VaultGate code attestation sender — run this in your CI pipeline.
 *
 *   node send-attestation.mjs attestation.json
 *
 * Needs only Node.js 18+ (no dependencies) and these environment variables:
 *   VAULTGATE_SECRET  the signing secret from the VaultGate admin page
 *   JIRA_SITE         e.g. https://your-site.atlassian.net
 *   JIRA_USER         your CI service account's email
 *   JIRA_TOKEN        that account's Atlassian API token
 *
 * attestation.json describes ONE pull request (see the VaultGate admin page,
 * "Code evidence" tab, for the format). This script:
 *   1. fills in sentAt (now) if it is missing,
 *   2. signs the exact JSON text with HMAC-SHA256,
 *   3. for every ticket in issueKeys, reads the ticket's "vaultgate-code"
 *      property, replaces any older attestation for the same pull request,
 *      and writes it back with Jira's REST API.
 *
 * It never sends the secret anywhere. VaultGate verifies the signature itself.
 */
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const PROPERTY = 'vaultgate-code';
const MAX_ATTESTATIONS = 20;

const file = process.argv[2];
const { VAULTGATE_SECRET, JIRA_SITE, JIRA_USER, JIRA_TOKEN } = process.env;
if (!file || !VAULTGATE_SECRET || !JIRA_SITE || !JIRA_USER || !JIRA_TOKEN) {
  console.error('Usage: VAULTGATE_SECRET=... JIRA_SITE=... JIRA_USER=... JIRA_TOKEN=... node send-attestation.mjs attestation.json');
  process.exit(2);
}

const body = JSON.parse(readFileSync(file, 'utf8'));
if (!body.sentAt) body.sentAt = new Date().toISOString();
const payload = JSON.stringify(body);
const signature = `sha256=${createHmac('sha256', VAULTGATE_SECRET).update(payload, 'utf8').digest('hex')}`;
const samePr = (text) => {
  try {
    const other = JSON.parse(text);
    return other.provider === body.provider && other.repository === body.repository && String(other.pullRequest?.id) === String(body.pullRequest?.id);
  } catch {
    return false;
  }
};

const auth = `Basic ${Buffer.from(`${JIRA_USER}:${JIRA_TOKEN}`).toString('base64')}`;
const base = JIRA_SITE.replace(/\/+$/, '');

let failed = false;
for (const issueKey of body.issueKeys || []) {
  const url = `${base}/rest/api/3/issue/${encodeURIComponent(issueKey)}/properties/${PROPERTY}`;
  const current = await fetch(url, { headers: { Authorization: auth, Accept: 'application/json' } });
  if (!current.ok && current.status !== 404) {
    console.error(`${issueKey}: could not read the property (${current.status}).`);
    failed = true;
    continue;
  }
  const existing = current.ok ? (await current.json()).value?.attestations || [] : [];
  const attestations = [...existing.filter((a) => !samePr(a.payload)), { payload, signature }].slice(-MAX_ATTESTATIONS);
  const put = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ attestations }),
  });
  if (!put.ok) {
    console.error(`${issueKey}: could not write the attestation (${put.status}): ${(await put.text()).slice(0, 200)}`);
    failed = true;
    continue;
  }
  console.log(`${issueKey}: attestation for ${body.repository || body.provider}#${body.pullRequest?.id} written.`);
}
process.exit(failed ? 1 : 0);
