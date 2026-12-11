/**
 * Code evidence — who wrote the code, and who reviewed it.
 *
 * The code is the part of a release that actually moves money, so the
 * two-person rule must cover it too. Jira does not offer apps a supported way
 * to read pull requests, and most banks run GitHub Enterprise, GitLab or
 * Bitbucket Data Center on their own servers anyway. So VaultGate accepts
 * SIGNED CODE ATTESTATIONS: the bank's CI pipeline writes the facts of each
 * pull request into the Jira ticket itself (issue property "vaultgate-code",
 * using Jira's normal REST API), signed with a secret only VaultGate and the
 * bank know. Nothing calls into VaultGate from outside, so the app stays
 * "Runs on Atlassian". See tools/send-attestation.mjs.
 *
 * Property format:
 *   { "attestations": [ { "payload": "<the exact JSON text>", "signature": "sha256=<hex>" } ] }
 * The signature is HMAC-SHA256 over the payload text. Anyone could write the
 * property, but nobody can produce a valid signature without the secret, and
 * the ticket key is INSIDE the signed payload, so evidence copied from one
 * ticket to another is refused. Any attestation that fails verification is a
 * tampering signal and blocks approval until it is removed or re-sent.
 *
 * From verified attestations VaultGate learns:
 *   - the PR author and every commit author  -> they count as "involved",
 *     so they can never approve the release (SoD)
 *   - the PR approvers                       -> checked for independence:
 *       CR-1  a PR approver also wrote code in that PR
 *       CR-2  a PR has no approver at all
 *   - the changed files                      -> feed risk + protected paths
 *   - the merged commit                      -> the "approved commit" for the
 *                                               Approved = Shipped check
 *
 * People are identified by provider login or email ("github:priya-dev",
 * "email:priya@bank.com"). An admin maps those to Atlassian accounts. An
 * UNMAPPED person can't be proven independent, so (zero tolerance) a release
 * that requires code evidence is blocked until they are mapped.
 *
 * Everything in this file is PURE except the small storage helpers at the end.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { LEVELS } from '../rules/policy.js';

export const PROVIDERS = ['github', 'gitlab', 'bitbucket', 'azure', 'git'];
export const ATTESTATION_PROPERTY = 'vaultgate-code';
export const MAX_ATTESTATIONS = 20;
const MAX_COMMITS = 500;
const MAX_FILES = 2000;
const MAX_PEOPLE = 50;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/;
const SHA = /^[0-9a-f]{7,64}$/i;

/* ============================ identities ============================ */

/** Identity keys for one person, most specific first. Pure. */
export function identityKeys(provider, person) {
  if (!person || typeof person !== 'object') return [];
  const keys = [];
  if (person.accountId) keys.push(`atlassian:${String(person.accountId)}`);
  if (person.login) keys.push(`${provider}:${String(person.login).toLowerCase()}`);
  if (person.email) keys.push(`email:${String(person.email).toLowerCase()}`);
  return keys;
}

/** Short readable name for a person in messages. Pure. */
export function personLabel(provider, person) {
  if (!person) return 'unknown';
  if (person.login) return `${provider}:${person.login}`;
  if (person.email) return person.email;
  if (person.accountId) return `account ${person.accountId}`;
  return 'unknown';
}

/**
 * Map a person to an Atlassian account id using the admin's identity map.
 * Bitbucket Cloud reports Atlassian account ids directly. Pure.
 * `identities` = [{ accountId, ids: ['github:priya-dev', 'email:priya@bank.com'] }]
 */
export function resolvePerson(provider, person, identities) {
  if (person?.accountId) return String(person.accountId);
  const keys = identityKeys(provider, person);
  for (const entry of identities || []) {
    const ids = (entry.ids || []).map((x) => String(x).toLowerCase());
    if (keys.some((k) => ids.includes(k))) return entry.accountId;
  }
  return null;
}

/** Validate one identity-map entry from settings. Pure. */
export function normalizeIdentity(entry) {
  if (!entry || typeof entry !== 'object' || !entry.accountId || !Array.isArray(entry.ids)) return null;
  const ids = entry.ids.map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const ok = ids.length && ids.every((x) => {
    const [kind, ...rest] = x.split(':');
    return rest.join(':').length > 0 && [...PROVIDERS, 'email'].includes(kind);
  });
  return ok ? { accountId: String(entry.accountId), name: String(entry.name || '').slice(0, 80), ids } : null;
}

/* =========================== attestations =========================== */

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const cleanPerson = (p) => (isObj(p)
  ? {
    ...(p.login ? { login: String(p.login).slice(0, 100) } : {}),
    ...(p.email ? { email: String(p.email).slice(0, 200) } : {}),
    ...(p.accountId ? { accountId: String(p.accountId).slice(0, 128) } : {}),
  }
  : null);
const hasIdentity = (p) => Boolean(p && (p.login || p.email || p.accountId));

/**
 * Strictly validate an attestation body. Anything unexpected is REJECTED,
 * never "fixed". Returns { ok, error, value }. Pure.
 */
export function validateAttestation(body) {
  const fail = (error) => ({ ok: false, error, value: null });
  if (!isObj(body)) return fail('Body must be a JSON object.');
  const provider = String(body.provider || '').toLowerCase();
  if (!PROVIDERS.includes(provider)) return fail(`provider must be one of: ${PROVIDERS.join(', ')}.`);

  const issueKeys = Array.isArray(body.issueKeys) ? body.issueKeys.map(String) : [];
  if (!issueKeys.length || issueKeys.length > 20 || !issueKeys.every((k) => ISSUE_KEY.test(k))) {
    return fail('issueKeys must list 1 to 20 Jira issue keys like PAY-12.');
  }

  const sentAt = Date.parse(body.sentAt);
  if (Number.isNaN(sentAt)) return fail('sentAt must be an ISO date-time.');

  const pr = body.pullRequest;
  if (!isObj(pr) || !String(pr.id || '').trim()) return fail('pullRequest.id is required.');
  const author = cleanPerson(pr.author);
  if (!hasIdentity(author)) return fail('pullRequest.author needs a login, email or accountId.');
  const approvers = Array.isArray(pr.approvers) ? pr.approvers.map(cleanPerson) : null;
  if (!approvers || approvers.length > MAX_PEOPLE || !approvers.every(hasIdentity)) {
    return fail(`pullRequest.approvers must be a list (max ${MAX_PEOPLE}) of people with a login, email or accountId.`);
  }
  const state = String(pr.state || '').toUpperCase();
  if (!['OPEN', 'MERGED', 'DECLINED'].includes(state)) return fail('pullRequest.state must be OPEN, MERGED or DECLINED.');
  const mergeSha = pr.mergeSha ? String(pr.mergeSha) : null;
  if (mergeSha && !SHA.test(mergeSha)) return fail('pullRequest.mergeSha must be a commit id.');
  if (state === 'MERGED' && !mergeSha) return fail('A MERGED pull request must include mergeSha.');

  const commits = Array.isArray(body.commits) ? body.commits : null;
  if (!commits || !commits.length || commits.length > MAX_COMMITS) return fail(`commits must list 1 to ${MAX_COMMITS} commits.`);
  const cleanCommits = [];
  for (const c of commits) {
    const author = cleanPerson(c?.author);
    if (!isObj(c) || !SHA.test(String(c.sha || '')) || !hasIdentity(author)) {
      return fail('Each commit needs a sha and an author with a login, email or accountId.');
    }
    cleanCommits.push({ sha: String(c.sha).toLowerCase(), author });
  }

  const files = Array.isArray(body.files) ? body.files.map(String) : [];
  if (files.length > MAX_FILES) return fail(`files may list at most ${MAX_FILES} paths.`);

  return {
    ok: true,
    error: null,
    value: {
      provider,
      repository: String(body.repository || '').slice(0, 200),
      issueKeys,
      sentAt: new Date(sentAt).toISOString(),
      pullRequest: {
        id: String(pr.id).slice(0, 50),
        title: String(pr.title || '').slice(0, 200),
        url: String(pr.url || '').slice(0, 500),
        state,
        author,
        approvers,
        mergeSha: mergeSha ? mergeSha.toLowerCase() : null,
      },
      commits: cleanCommits,
      files: files.map((f) => f.slice(0, 300)),
    },
  };
}

/** HMAC-SHA256 signature check, constant time. Header: "sha256=<hex>". Pure. */
export function verifySignature(rawBody, header, secret) {
  if (!secret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice(7), 'hex');
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The signature a sender must put in the X-VaultGate-Signature header. Pure. */
export function signBody(rawBody, secret) {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

/**
 * Verify every attestation in a ticket's "vaultgate-code" property. Pure.
 * Returns { valid: [attestation], rejected: [{ index, reason }] }.
 * An attestation is valid only if: a secret exists, the signature matches
 * the exact payload text, the payload passes strict validation, and THIS
 * ticket is one of the issueKeys it was signed for.
 */
export function verifyAttestations(property, issueKey, secret) {
  const valid = [];
  const rejected = [];
  if (property === null || property === undefined) return { valid, rejected };
  const list = Array.isArray(property?.attestations) ? property.attestations : null;
  if (!list) return { valid, rejected: [{ index: 0, reason: 'The vaultgate-code property is not in the expected format ({ attestations: [...] }).' }] };
  if (list.length > MAX_ATTESTATIONS) return { valid, rejected: [{ index: 0, reason: `More than ${MAX_ATTESTATIONS} attestations on one ticket.` }] };

  list.forEach((entry, index) => {
    const reject = (reason) => rejected.push({ index, reason });
    if (!secret) return reject('No signing secret is set in VaultGate, so this attestation cannot be verified.');
    if (typeof entry?.payload !== 'string') return reject('Attestation has no payload text.');
    if (!verifySignature(entry.payload, entry.signature, secret)) return reject('Signature does not match: not signed with the current VaultGate secret, or the payload was changed.');
    let body;
    try {
      body = JSON.parse(entry.payload);
    } catch {
      return reject('Payload is not valid JSON.');
    }
    const check = validateAttestation(body);
    if (!check.ok) return reject(check.error);
    if (!check.value.issueKeys.includes(issueKey)) return reject(`Signed for ${check.value.issueKeys.join(', ')}, not for ${issueKey}. Evidence copied from another ticket is refused.`);
    valid.push({ ...check.value, attestationHash: sha256Hex(entry.payload) });
    return undefined;
  });

  // A newer attestation for the same pull request replaces the older one.
  const latest = new Map();
  for (const att of valid) {
    const id = `${att.provider}|${att.repository}|${att.pullRequest.id}`;
    if (!latest.has(id) || latest.get(id).sentAt < att.sentAt) latest.set(id, att);
  }
  return { valid: [...latest.values()], rejected };
}

const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/* ========================= evidence from code ========================= */

/**
 * Turn stored attestations for one ticket into evidence. Pure.
 * Returns { available, source, prs, involvement[], unmapped[], findings[], files[], latestMergeSha }
 */
export function codeEvidence(attestations, identities, rejected = []) {
  if (!attestations?.length) {
    return { available: false, reason: 'No verified code attestation on this ticket yet.', prs: [], involvement: [], unmapped: [], findings: [], rejected, files: [], latestMergeSha: null };
  }
  const involvement = [];
  const unmapped = new Set();
  const findings = [];
  const files = new Set();
  const prs = [];

  for (const att of attestations) {
    const { provider, pullRequest: pr } = att;
    const ref = `${att.repository || provider}#${pr.id}`;
    // Resolve everyone once; keep the raw keys so an unmapped approver who
    // is ALSO the author is still caught by matching identity keys.
    const who = (p) => ({ p, accountId: resolvePerson(provider, p, identities), keys: identityKeys(provider, p), label: personLabel(provider, p) });
    const author = who(pr.author);
    const committers = att.commits.map((c) => who(c.author));
    const approvers = pr.approvers.map(who);
    const writers = [author, ...committers];

    for (const person of [author, ...committers, ...approvers]) {
      if (!person.accountId) unmapped.add(person.label);
    }
    if (author.accountId) {
      involvement.push({ accountId: author.accountId, kind: 'code-author', label: `opened pull request ${ref}`, ref, refType: 'code', url: pr.url || null, when: att.sentAt });
    }
    const committed = new Map();
    for (const c of committers) if (c.accountId) committed.set(c.accountId, (committed.get(c.accountId) || 0) + 1);
    for (const [accountId, n] of committed) {
      involvement.push({ accountId, kind: 'code-commit', label: `wrote ${n} commit${n === 1 ? '' : 's'} in pull request ${ref}`, ref, refType: 'code', url: pr.url || null, when: att.sentAt });
    }

    // CR-1: a PR approver also wrote code in it (by account OR by identity key).
    const sameAs = (x, y) => (x.accountId && x.accountId === y.accountId) || x.keys.some((k) => y.keys.includes(k));
    for (const ap of approvers) {
      if (writers.some((w) => sameAs(ap, w))) {
        findings.push({ rule: 'CR-1', ref, text: `Pull request ${ref} was approved by ${ap.label}, who also wrote code in it.` });
      }
    }
    // CR-2: nobody approved the PR.
    if (!approvers.length) {
      findings.push({ rule: 'CR-2', ref, text: `Pull request ${ref} has no code-review approval.` });
    }
    // Same person can't count as the only independent reviewer of their own PR.
    const independent = approvers.filter((ap) => !writers.some((w) => sameAs(ap, w)));
    att.files.forEach((f) => files.add(f));
    prs.push({
      ref,
      provider,
      repository: att.repository,
      id: pr.id,
      title: pr.title,
      url: pr.url,
      state: pr.state,
      mergeSha: pr.mergeSha,
      author: { accountId: author.accountId, label: author.label },
      approvers: approvers.map((a) => ({ accountId: a.accountId, label: a.label })),
      independentApprovals: independent.length,
      commits: att.commits.length,
      sentAt: att.sentAt,
      attestationHash: att.attestationHash || null,
    });
  }
  const merged = attestations.filter((a) => a.pullRequest.mergeSha).sort((a, b) => (a.sentAt < b.sentAt ? -1 : 1));
  return {
    available: true,
    source: 'signed-attestation',
    prs,
    involvement,
    unmapped: [...unmapped],
    findings,
    rejected,
    files: [...files],
    latestMergeSha: merged.length ? merged[merged.length - 1].pullRequest.mergeSha : null,
  };
}

/** Is verified code evidence REQUIRED for this release? Pure. */
export function codeRequired(risk, protectedHits, config) {
  const min = config.codeEvidenceMinRisk || 'HIGH';
  if ((protectedHits || []).length) return true;
  if (min === 'NEVER') return false;
  return LEVELS.indexOf(risk?.level || 'CRITICAL') >= LEVELS.indexOf(min);
}

/**
 * The code gate, applied to every approver. Returns null or { reason, message }.
 * Pure. Order: findings always block; missing / unmapped evidence blocks only
 * when code evidence is required for this release.
 */
export function codeGate(code, required) {
  if (code?.rejected?.length) {
    return {
      reason: 'CODE',
      message: `VaultGate: a code attestation on this ticket failed verification, which can mean tampering.\n${code.rejected.slice(0, 3).map((r) => `• ${r.reason}`).join('\n')}\nRemove it or have CI send it again, then try again.`,
    };
  }
  if (code?.findings?.length) {
    return {
      reason: 'CODE',
      message: `VaultGate: the code review was not independent.\n${code.findings.slice(0, 4).map((f) => `• ${f.text}`).join('\n')}\nGet an independent code-review approval on the pull request, then try again.`,
    };
  }
  if (!required) return null;
  if (!code?.available) {
    return {
      reason: 'CODE',
      message: 'VaultGate: this release needs verified code evidence (who wrote and who reviewed the code), but this ticket has no signed code attestation. Ask your CI pipeline to send it.',
    };
  }
  if (code.unmapped?.length) {
    return {
      reason: 'CODE',
      message: `VaultGate: these code authors or reviewers are not linked to a Jira user, so their independence can't be proven: ${code.unmapped.slice(0, 5).join(', ')}. Ask a Jira admin to add them to the code identity map.`,
    };
  }
  return null;
}

/* ======================= storage (not pure) ======================= */

const SECRET_KEY = 'code-intake-secret';

/** The signing secret lives in Forge's encrypted secret storage. */
export async function getIntakeSecret() {
  return kvs.getSecret(SECRET_KEY);
}
export async function setIntakeSecret(value) {
  await kvs.setSecret(SECRET_KEY, value);
}

/** Small audit log of secret rotations (who and when, never the secret). */
export async function logSecretRotation(by) {
  const log = (await kvs.get('code-secret-log')) || [];
  log.push({ by, at: new Date().toISOString() });
  await kvs.set('code-secret-log', log.slice(-50));
}
export async function getSecretLog() {
  return (await kvs.get('code-secret-log')) || [];
}
