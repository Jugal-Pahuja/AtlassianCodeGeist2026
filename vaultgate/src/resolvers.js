/**
 * Backend for the two screens:
 *   - Issue panel  (F5 chain map, F6 explain + fix-it, F4 drift diff)
 *   - Admin page   (settings, chain verification, F2 insights, demo tamper)
 *   Part C/D: replay scan (F16), two-admin settings (F17), rule packs + radar
 *   (F18), shipped=approved (F19), access cleanup (F21), incident trace-back
 *   (F22), approver promise (F23), sample picker (F24), risk board (F27).
 *
 * Every resolver that shows issue data first checks, AS THE USER, that they
 * can see that issue. Only then does it use the app's permissions.
 */
import ResolverModule from '@forge/resolver';

// @forge/resolver is a CommonJS package; depending on how the bundler wraps it,
// the class arrives either directly or on `.default`. Accept both.
const Resolver = ResolverModule.default || ResolverModule;
import { getConfig, normalizeConfig } from './lib/rules/config.js';
import { involvedPeople } from './lib/rules/sod.js';
import {
  getReceiptsForIssue, verifyReceiptList, getReceipt, loadAllReceipts, verifyChain,
  computeReceiptHash, checkReceiptContent, GENESIS, demoTamper, demoRestore, isReleaseReceipt, appendReceipt,
} from './lib/record/receipts.js';
import { HARD_LOCKS } from './lib/rules/locks.js';
import { leadTimeStats, templateLabel } from './lib/change/autopilot.js';
import { startCabScan, cabScanStep, getCabScan, publishCabAgenda } from './lib/change/cab.js';
import { parseRequests, answerRequests, buildRequestPack, requestPageBody } from './lib/record/auditor.js';
import { getIntakeSecret, setIntakeSecret, logSecretRotation, getSecretLog, PROVIDERS, ATTESTATION_PROPERTY } from './lib/change/code.js';
import { randomBytes } from 'node:crypto';
import { buildHome, getCheckRuns } from './lib/reports/setup.js';
import { runSelfTest } from './lib/record/selftest.js';
import { publishAnchor, checkAnchor } from './lib/record/anchor.js';
import { CONTROLS, FRAMEWORK_NOTE } from './lib/rules/controls.js';
import { asApp as appApi, route as forgeRoute } from '@forge/api';
import {
  reviewFingerprint, textDiff, summarizeReview, getReviewRecord, recordReviewActivity, saveReviewNote, REVIEW_SECTIONS,
} from './lib/change/review.js';
import { getState } from './lib/rules/state.js';
import { findBuddyRings, findRubberStamps, ringForPair, getBuddyRingsCached } from './lib/reports/insights.js';
import { probeGraph, QUERY_STEPS, KEYS_STORE, cleanKeys, teamOverlap } from './lib/atlassian/graph.js';
import { groupDeploys } from './lib/change/shipcheck.js';
import { parseRuleFile, RULE_FILE_TEMPLATE } from './lib/record/rulefile.js';
import { assertUserCanViewIssue, assertJiraAdmin, addUserComment, addAppComment, adf, getIssue, getAssignableUsers } from './lib/atlassian/jira.js';
import { kvs } from '@forge/kvs';
import { assess, decide, signPromise, needsPromise, PROMISE_ITEMS } from './lib/rules/gate.js';
import { findApprovers, handoverNote } from './lib/change/approvers.js';
import { invokeBreakGlass, getBreakGlassLog } from './lib/change/breakglass.js';
import { reviewersFor } from './reviewValidator.js';

/** F7: who may close a break-glass review ticket (anyone but the override's people). */
async function reviewView(entry, reviewKey, viewerId) {
  const blocked = await reviewersFor(entry);
  const reviewers = (await getAssignableUsers(reviewKey, 50))
    .filter((u) => u.accountType === 'atlassian' && u.active !== false && !blocked.has(u.accountId))
    .slice(0, 5)
    .map((u) => ({ accountId: u.accountId }));
  return { viewerBlocked: blocked.has(viewerId), reviewers };
}
import { breakGlassAllowed } from './lib/rules/policy.js';
import {
  buildScorecard, buildAuditPack, publishAuditRoom, pickSample, buildSamplePack, allRuleTags, upsertPage, attachJson,
} from './lib/record/audit.js';
import { proposeChange, approveChange, rejectChange, getProposal, diffConfig, explainChanges } from './lib/record/governance.js';
import { applyPack, removePack, listPacks } from './lib/record/packs.js';
import { startReplay, replayStep, getReplay } from './lib/reports/replay.js';
import { scanProjectAccess, removeRole } from './lib/atlassian/access.js';
import { traceIncident, isIncident } from './lib/reports/trace.js';
import { buildBoard, loadBoardInputs, loadStates } from './lib/reports/board.js';
import { getDrafts, approveDraft, rejectDraft, getAlerts, markAlert } from './lib/reports/radar.js';
import { adfToText } from './lib/rules/util.js';
import { getPageText } from './lib/atlassian/confluence.js';

const resolver = new Resolver();

/** Check one receipt in place: its own fingerprint, and its link to the one before. */
async function verifySingleReceipt(receipt) {
  const selfOk = await checkReceiptContent(receipt);
  let linkOk = true;
  if (receipt.seq > 1) {
    const prev = await getReceipt(receipt.seq - 1);
    linkOk = Boolean(prev) && prev.hash === receipt.prevHash;
  } else {
    linkOk = receipt.prevHash === GENESIS;
  }
  return { ok: selfOk && linkOk, selfOk, linkOk };
}

/**
 * Everything the issue panel needs in one call.
 */
/** F22: data for an incident ticket — recent releases that touched the same system. */
async function incidentView(issue, config) {
  const f = issue.fields || {};
  const incident = {
    text: `${f.summary || ''}\n${adfToText(f.description)}`,
    labels: f.labels || [],
    components: (f.components || []).map((c) => c.name),
    created: f.created,
  };
  const trace = traceIncident(incident, await loadAllReceipts(), await loadStates(), config);
  return { mode: 'incident', issueKey: issue.key, summary: f.summary, trace, attached: await kvs.get(`trace-attached:${issue.key}`) };
}

resolver.define('getOverview', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context.extension?.issue?.key;
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();

  // F22: outage tickets get the trace-back view instead of the release view.
  const issue = await getIssue(issueKey);
  if (isIncident({ projectKey: issue.fields?.project?.key, issueType: issue.fields?.issuetype?.name }, config)) {
    return incidentView(issue, config);
  }
  // F7: VaultGate's own break-glass review ticket is not a release.
  const review = (await getBreakGlassLog()).find((e) => e.reviewKey === issueKey);
  if (review) {
    return {
      mode: 'breakGlassReview', issueKey, releaseKey: review.issueKey,
      reason: review.reason || null, incidentKey: review.incidentKey || null,
      at: review.at, deadline: review.deadline, reviewedAt: review.reviewedAt || null,
      status: issue.fields?.status?.name || null,
      ...(await reviewView(review, issueKey, context.accountId)),
    };
  }
  const viewerId = context.accountId;

  // One assessment (Part A + Part B rules), then the decision for the viewer.
  const a = await assess(issueKey, config);
  const evidence = a.evidence;
  const gate = decide(a, viewerId, config);
  const viewerDecision = {
    allowed: gate.allowed,
    reason: gate.reason,
    message: gate.message,
    violations: gate.sod?.violations || [],
    warnings: gate.sod?.warnings || [],
  };
  const people = involvedPeople(evidence);
  // Teamwork Graph: shared Atlassian teams between the viewer and the people
  // who worked on this release. Warning only; never part of the decision.
  let teamCheck = null;
  try {
    teamCheck = await teamOverlap({ approverId: viewerId, peopleIds: people.map((p) => p.accountId), keys: (await kvs.get(KEYS_STORE)) || {}, kvs });
    if (teamCheck) await kvs.set(`team-overlap:${issueKey}:${viewerId}`, teamCheck, { ttl: { unit: 'DAYS', value: 7 } });
  } catch (error) {
    console.warn(`VaultGate: team check skipped for ${issueKey}: ${error.message}`);
  }

  // Release approvals only; a BYPASS record (approved without VaultGate) is
  // reported separately so it can never look like a valid approval.
  const issueRecords = await getReceiptsForIssue(issueKey);
  const receipts = issueRecords.filter(isReleaseReceipt);
  const bypassRecord = issueRecords.filter((r) => r.kind === 'BYPASS').at(-1) || null;
  const state = await getState(issueKey);
  // F4 re-approval: when a release was changed after approval and VaultGate
  // sent it back (state REOPENED), its last receipt is history, not the
  // current approval. Treat the ticket as "not approved yet" so the panel
  // shows who can approve it again and offers "Find an approver".
  const lastReceipt = receipts[receipts.length - 1] || null;
  // A bypassed ticket moved back out of the approval status is reopened too:
  // the bypass stays as history, but it is no longer the ticket's status.
  const bypassCleared = Boolean(bypassRecord) && state?.state === 'REOPENED' && state.receiptSeq === bypassRecord.seq;
  const reopened = state?.state === 'REOPENED' && (lastReceipt?.seq === state.receiptSeq || bypassCleared);
  const latest = reopened ? null : lastReceipt;
  const latestCheck = latest ? await verifySingleReceipt(latest) : null;

  // Live drift: compare what's there now against what was approved.
  const liveDrift = [];
  if (latest && state?.state !== 'SHIPPED') {
    for (const approved of latest.evidence.pages.filter((p) => p.ok)) {
      const now = evidence.pages.find((p) => p.id === approved.id);
      if (now?.ok && now.version > approved.version) {
        liveDrift.push({ type: 'page', pageId: approved.id, title: approved.title, approvedVersion: approved.version, newVersion: now.version });
      } else if (!now) {
        liveDrift.push({ type: 'unlinked', pageId: approved.id, title: approved.title, approvedVersion: approved.version });
      }
    }
    if (latest.evidence.ticket.contentHash !== evidence.root.contentHash) {
      liveDrift.push({ type: 'ticket', summary: 'Ticket summary/description changed since approval' });
    }
  }

  // Buddy-ring check for (viewer as approver, owner of this work).
  // Cached: rebuilt only when a new receipt arrives (not on every view).
  const rings = await getBuddyRingsCached(config);
  const ownerId = evidence.root.assigneeId || evidence.root.creatorId;
  const viewerRing = ringForPair(rings, viewerId, ownerId);
  const latestRing = latest ? ringForPair(rings, latest.approverId, latest.ownerId) : null;

  // F11: ranked independent approvers (always shown: quorum may need several).
  const needed = [
    ...(a.risk.level === 'CRITICAL' ? [...config.securityApprovers, ...config.complianceApprovers] : []),
    ...(a.needsSeniorLead ? config.seniorLeads : []),
  ];
  const suggestions = state?.state === 'CLEARED' ? [] : await findApprovers({
    issueKey, evidence, config, rings, excludeIds: [viewerId, ...a.signoffs.map((x) => x.accountId)], needed,
  });

  return {
    issueKey,
    viewerId,
    config: { depth: config.depth, expiryDays: config.expiryDays },
    evidence: {
      root: evidence.root,
      issues: evidence.issues,
      pages: evidence.pages,
      code: evidence.code,
      codeFiles: evidence.codeFiles || [],
      statusEnteredAt: evidence.statusEnteredAt,
    },
    people,
    viewerDecision,
    teamCheck,
    viewerRing,
    suggestions,
    // Set when the release was sent back for re-approval after a change.
    reopened: reopened ? {
      previousSeq: state.receiptSeq,
      movedTo: state.movedTo || null,
      at: state.since,
      reason: state.withdrawn ? `Moved back to "${state.withdrawn.to}"` : ((state.drift || []).at(-1)?.summary || 'Changed after approval'),
      withdrawn: state.withdrawn || null,
    } : null,
    receipt: latest ? {
      seq: latest.seq,
      hash: latest.hash,
      prevHash: latest.prevHash,
      approverId: latest.approverId,
      approvedAt: latest.approvedAt,
      pages: latest.evidence.pages,
      warnings: latest.warnings,
      check: latestCheck,
      ring: latestRing,
      kind: latest.kind || 'NORMAL',
      signoffs: latest.signoffs || [latest.approverId],
      risk: latest.risk || null,
      breakGlass: latest.breakGlass || null,
      ruleTags: latest.ruleTags || [],
      approvedCommit: latest.approvedCommit || null,
      promises: latest.promises || {},
      watchOnlyBlock: latest.watchOnlyBlock || null,
      reviews: latest.reviews || {},
      reviewObservations: latest.reviewObservations || [],
    } : null,
    receiptCount: receipts.length,
    // Part B
    risk: a.risk,
    precheck: a.precheck,
    freeze: a.freeze,
    signoffs: a.signoffs,
    contractors: a.contractors,
    needsSeniorLead: a.needsSeniorLead,
    aiChanges: evidence.aiChanges || [],
    breakGlass: a.breakGlass,
    breakGlassAvailable: breakGlassAllowed(config, viewerId),
    fastLane: a.precheck.green && a.risk.level !== 'CRITICAL',
    fastLanePinged: await kvs.get(`fastlane:${issueKey}`),
    handover: handoverNote(evidence, a.risk, a.precheck),
    // Part C/D
    mode: 'release',
    watchOnly: config.watchOnly,
    promise: {
      needed: needsPromise(a, config),
      items: PROMISE_ITEMS,
      signedByViewer: Boolean(a.promises?.[viewerId]),
      signedBy: Object.keys(a.promises || {}),
    },
    agents: evidence.agents || [],
    deploys: groupDeploys(((await kvs.get('deploy-log')) || []).filter((d) => d.issueKey === issueKey)).slice(-3),
    approvedCommit: latest?.approvedCommit || null,
    state: state || null,
    liveDrift,
    // Hard lock: approved without the VaultGate check.
    bypass: bypassRecord && (!latest || bypassRecord.seq > latest.seq)
      ? { seq: bypassRecord.seq, at: bypassRecord.approvedAt, by: bypassRecord.approverId, to: bypassRecord.transition?.to || null, cleared: bypassCleared }
      : null,
    // Code evidence: is it required for this release?
    needsCode: Boolean(a.needsCode),
    // Review Room: the viewer's own review of the CURRENT version.
    review: summarizeReview(await getReviewRecord(issueKey, viewerId), reviewFingerprint(evidence)),
    requireReviewRoom: Boolean(config.requireReviewRoom),
    // Change Autopilot.
    autopilot: {
      on: Boolean(config.changeAutopilot),
      lane: a.lane,
      templateLabel: a.lane?.template ? templateLabel(a.lane.template.id) : null,
      cabMembers: config.cabMembers || [],
      cabSigned: a.signoffs.some((s) => (config.cabMembers || []).includes(s.accountId)),
      approvedLane: latest?.lane || null,
    },
  };
});

/** Before/after text diff for a linked page (F4). */
resolver.define('getDiff', async ({ payload }) => {
  const { issueKey, pageId, fromVersion, toVersion } = payload;
  await assertUserCanViewIssue(issueKey);
  // Only allow diffs of pages that this ticket's receipt actually covers.
  const receipts = await getReceiptsForIssue(issueKey);
  const covered = receipts.some((r) => r.evidence.pages.some((p) => p.id === String(pageId)));
  if (!covered) throw new Error('That page is not part of this ticket\'s approval.');

  const [before, after] = await Promise.all([getPageText(pageId, fromVersion), getPageText(pageId, toVersion)]);
  return { title: after.title, fromVersion, toVersion, ...textDiff(before.text, after.text) };
});

/** F6 fix-it: ask an independent person to approve (posts a comment as the user). */
resolver.define('requestApproval', async ({ payload, context }) => {
  const { issueKey, accountId } = payload;
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const a = await assess(issueKey, config);
  const evidence = a.evidence;
  // Re-check on the server: never trust the UI's list.
  if (evidence.involvement.some((i) => i.accountId === accountId)) {
    throw new Error('That person was involved in this work, so they cannot approve it.');
  }
  if ((config.contractors || []).includes(accountId)) {
    throw new Error('That person is a contractor and cannot approve releases.');
  }
  await addUserComment(issueKey, [
    adf.paragraph(
      adf.mention(accountId),
      adf.text(' could you review and approve this release? VaultGate confirmed you were not involved in the ticket or its linked docs, so you are an independent approver. '),
      adf.text('(Requested by '), adf.mention(context.accountId), adf.text(')'),
    ),
    // F11 handover note so the approver knows what to look at.
    ...handoverNote(evidence, a.risk, a.precheck).split('\n').map((line) => adf.paragraph(adf.text(line))),
  ]);
  return { ok: true };
});

/** F7: ask an independent person to close a break-glass review ticket. */
resolver.define('requestReview', async ({ payload, context }) => {
  const { issueKey, accountId } = payload || {};
  await assertUserCanViewIssue(issueKey);
  const entry = (await getBreakGlassLog()).find((e) => e.reviewKey === issueKey);
  if (!entry) throw new Error('This is not a VaultGate emergency review ticket.');
  // Re-check on the server: never trust the UI's list.
  if ((await reviewersFor(entry)).has(accountId)) {
    throw new Error('That person used or approved the override, so they cannot review it.');
  }
  await addUserComment(issueKey, [
    adf.paragraph(
      adf.mention(accountId),
      adf.text(` could you review the emergency release ${entry.issueKey} and move this ticket to Done? VaultGate confirmed you did not use or approve the override, so you are an independent reviewer. `),
      adf.text('(Requested by '), adf.mention(context.accountId), adf.text(')'),
    ),
  ]);
  return { ok: true };
});

/** F7: emergency override (reason or incident required; see lib/breakglass.js). */
resolver.define('breakGlass', async ({ payload, context }) => {
  const { issueKey, reason, incidentKey } = payload || {};
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const token = await invokeBreakGlass({ issueKey, accountId: context.accountId, reason, incidentKey, config });
  return { ok: true, reviewKey: token.reviewKey, expiresAt: token.expiresAt, deadline: token.deadline };
});

/* --------------------------------- Admin --------------------------------- */

/**
 * F17 helper: remember every Jira admin who opens the VaultGate admin page.
 *
 * Jira's REST API has no simple "list all Jira admins" call, so VaultGate
 * keeps its own list of admins it has seen (each one has just passed
 * assertJiraAdmin). The pending-settings box uses it to show who can approve
 * a change. Stored as { [accountId]: lastSeenIso }.
 */
async function rememberAdmin(accountId) {
  if (!accountId) return {};
  const seen = (await kvs.get('known-admins')) || {};
  seen[accountId] = new Date().toISOString();
  await kvs.set('known-admins', seen);
  return seen;
}

resolver.define('getAdmin', async ({ context }) => {
  await assertJiraAdmin();
  let anchorStatus = null;
  try {
    anchorStatus = await checkAnchor();
  } catch (error) {
    anchorStatus = { ok: false, reason: `Could not check the anchor (${error.message}).` };
  }
  const knownAdmins = await rememberAdmin(context.accountId);
  const config = await getConfig();
  const receipts = await loadAllReceipts();
  const verification = verifyReceiptList(receipts);
  const head = await verifyChain();
  return {
    config,
    verification: verification.ok ? head : verification,
    receipts: receipts.slice(-50).reverse().map((r) => ({
      seq: r.seq,
      issueKey: r.issueKey,
      summary: r.summary,
      approverId: r.approverId,
      ownerId: r.ownerId,
      approvedAt: r.approvedAt,
      hash: r.hash,
      warnings: (r.warnings || []).map((w) => w.title),
      tamperedForDemo: Boolean(r.tamperedForDemo),
      kind: r.kind || 'NORMAL',
      redaction: Boolean(r.redaction),
      ruleTags: r.ruleTags || [],
      changes: r.kind === 'CONFIG_CHANGE' ? (r.changes || []).map((c) => c.key) : undefined,
    })),
    rings: findBuddyRings(receipts, config),
    rubberStamps: findRubberStamps(receipts),
    breakGlass: (await getBreakGlassLog()).slice(-50).reverse(),
    freezeQueue: (await kvs.get('freeze-queue')) || {},
    twg: { connected: Boolean(await kvs.get('twg-connection')), lastPublish: await kvs.get('twg-last-publish') },
    auditPage: await kvs.get('audit-page'),
    // Part C/D
    proposal: await getProposal(),
    // Admins VaultGate has seen (most recently active first); the UI removes the proposer.
    knownAdmins: Object.entries(knownAdmins).sort((a, b) => b[1].localeCompare(a[1])).map(([id]) => id),
    packs: listPacks(config.activePacks),
    replay: await getReplay(),
    radar: { alerts: (await getAlerts()).slice(-20).reverse(), drafts: (await getDrafts()).slice(-20).reverse() },
    ruleTags: allRuleTags(receipts),
    viewerId: context.accountId,
    // Hard locks + Change Autopilot.
    hardLocks: HARD_LOCKS,
    autopilot: {
      leadTime: leadTimeStats(receipts),
      cabScan: await getCabScan(),
      cabPage: await kvs.get('cab-page'),
      bypasses: receipts.filter((r) => r.kind === 'BYPASS').slice(-20).reverse()
        .map((r) => ({ seq: r.seq, issueKey: r.issueKey, at: r.approvedAt, by: r.approverId, to: r.transition?.to || null })),
    },
    auditorPage: await kvs.get('auditor-page'),
    // Control self-test: the latest run (a SELF_TEST record in the chain).
    lastSelfTest: (() => {
      const r = receipts.filter((x) => x.kind === 'SELF_TEST').at(-1);
      return r ? { seq: r.seq, at: r.approvedAt, by: r.approverId, passed: r.selfTest?.passed, total: r.selfTest?.total, results: r.selfTest?.results || [] } : null;
    })(),
    controls: { list: CONTROLS, note: FRAMEWORK_NOTE },
    // Chain anchor in Confluence (independent witness), checked on every load.
    anchor: anchorStatus,
    // Admin Home: headline numbers, setup checklist, recent activity, alerts.
    home: buildHome({
      anchor: anchorStatus,
      receipts,
      blocks: (await kvs.get('block-log')) || [],
      breakGlass: await getBreakGlassLog(),
      verification,
      config,
      checkRuns: await getCheckRuns(),
      hasSecret: Boolean(await getIntakeSecret()),
      twgConnected: Boolean(await kvs.get('twg-connection')),
      proposal: await getProposal(),
    }),
    // Review Room observations (facts for auditors, never penalties).
    reviewObservations: receipts.filter((r) => (r.reviewObservations || []).length).slice(-30).reverse()
      .flatMap((r) => r.reviewObservations.map((o) => ({ seq: r.seq, issueKey: r.issueKey, risk: r.risk?.level || null, at: r.approvedAt, ...o }))),
  };
});

/**
 * Control self-test: run every attack scenario against VaultGate's real
 * decision rules (made-up data only, nothing real is read or changed) and
 * record the run in the receipt chain as dated proof.
 */
resolver.define('runSelfTest', async ({ context }) => {
  await assertJiraAdmin();
  const result = runSelfTest();
  const receipt = await appendReceipt({
    version: 1,
    kind: 'SELF_TEST',
    issueKey: 'VAULTGATE-SELFTEST',
    summary: `Control self-test: ${result.passed} of ${result.total} passed`,
    approverId: context.accountId,
    ownerId: null,
    approvedAt: new Date().toISOString(),
    signoffs: [],
    evidence: { involved: [], pages: [], issues: [] },
    warnings: [],
    selfTest: { passed: result.passed, total: result.total, results: result.results.map(({ id, control, title, outcome, pass }) => ({ id, control, title, outcome, pass })) },
  }, { trackApproval: false });
  return { ...result, receipt: receipt.seq, at: receipt.approvedAt };
});

/** Anchor the receipt chain head in Confluence now (also done weekly). */
/** Teamwork Graph probe: what the graph returns on this site. Read-only, admin-only, runs as the admin. */
resolver.define('probeGraph', async ({ payload, context }) => {
  await assertJiraAdmin();
  const key = String(payload?.issueKey || '').trim().toUpperCase();
  let issueId = null;
  if (key) {
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) return { error: 'Give a ticket key like PAY-1, or leave it empty.' };
    await assertUserCanViewIssue(key);
    issueId = (await getIssue(key))?.id || null;
  }
  return probeGraph({ accountId: context.accountId, cloudId: context.cloudId, issueId, keys: (await kvs.get(KEYS_STORE)) || {} });
});

/** Teamwork Graph: the queries to register, and the keys saved so far. Admin only. */
resolver.define('graphSetup', async () => {
  await assertJiraAdmin();
  const keys = (await kvs.get(KEYS_STORE)) || {};
  return { queries: QUERY_STEPS.map((q) => ({ id: q.id, title: q.title, cypher: q.cypher, key: keys[q.id] || '' })) };
});

/** Teamwork Graph: save the query keys from the Query Builder. Admin only; keys are only ids, never queries. */
resolver.define('saveGraphKeys', async ({ payload }) => {
  await assertJiraAdmin();
  const { keys, errors } = cleanKeys(payload?.keys);
  if (errors.length) return { ok: false, errors };
  await kvs.set(KEYS_STORE, keys);
  return { ok: true, saved: Object.keys(keys).length };
});

resolver.define('anchorNow', async () => {
  await assertJiraAdmin();
  return publishAnchor((await getConfig()).auditSpaceKey);
});

/** Confluence spaces for the Audit Room picker (admin settings). */
resolver.define('listSpaces', async () => {
  await assertJiraAdmin();
  const res = await appApi().requestConfluence(forgeRoute`/wiki/api/v2/spaces?limit=100`, { headers: { Accept: 'application/json' } });
  if (!res.ok) return { spaces: [], error: `Could not list Confluence spaces (${res.status}).` };
  const body = await res.json();
  return { spaces: (body.results || []).map((s) => ({ key: s.key, name: s.name })).sort((a, b) => a.name.localeCompare(b.name)) };
});

/* ------------------------------ Review Room ------------------------------ */

/**
 * Open the Review Room. The SERVER works out what is being approved (never
 * the browser) and remembers it for this review: the fingerprint, each
 * linked doc with the version last approved, and the ticket text.
 */
resolver.define('reviewStart', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context.extension?.issue?.key;
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const a = await assess(issueKey, config);
  const fingerprint = reviewFingerprint(a.evidence);
  const lastApproved = (await getReceiptsForIssue(issueKey)).filter(isReleaseReceipt).at(-1) || null;
  const approvedVersions = Object.fromEntries((lastApproved?.evidence?.pages || []).filter((p) => p.ok).map((p) => [p.id, p.version]));
  const ctx = {
    fingerprint,
    pages: (a.evidence.pages || []).filter((p) => p.ok).map((p) => ({ id: p.id, title: p.title, version: p.version, approvedVersion: approvedVersions[p.id] || null })),
    ticket: { key: a.evidence.root.key, summary: a.evidence.root.summary, text: a.evidence.root.text },
  };
  await kvs.set(`review-ctx:${issueKey}:${context.accountId}`, ctx);
  const record = await recordReviewActivity(issueKey, context.accountId, fingerprint, 'summary');
  return { pages: ctx.pages, review: summarizeReview(record, fingerprint) };
});

/** Open one section: returns its content and notes that it was opened. */
resolver.define('reviewOpen', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context.extension?.issue?.key;
  const section = String(payload?.section || '');
  if (!REVIEW_SECTIONS.includes(section)) throw new Error('Unknown review section.');
  await assertUserCanViewIssue(issueKey);
  const ctx = await kvs.get(`review-ctx:${issueKey}:${context.accountId}`);
  if (!ctx) throw new Error('Open the Review Room first.');

  let content = null;
  if (section === 'spec') {
    content = await Promise.all(ctx.pages.map(async (p) => {
      try {
        const after = await getPageText(p.id, p.version);
        if (!p.approvedVersion || p.approvedVersion === p.version) {
          return { ...p, mode: p.approvedVersion ? 'unchanged' : 'full', text: after.text.slice(0, 20000) };
        }
        const before = await getPageText(p.id, p.approvedVersion);
        return { ...p, mode: 'diff', ...textDiff(before.text, after.text, 400) };
      } catch (error) {
        return { ...p, mode: 'error', error: `Could not load this page: ${error.message}` };
      }
    }));
  } else if (section === 'ticket') {
    content = ctx.ticket;
  }
  const record = await recordReviewActivity(issueKey, context.accountId, ctx.fingerprint, section);
  return { section, content, review: summarizeReview(record, ctx.fingerprint) };
});

/** Optional approver note, saved with the review and frozen into the receipt. */
resolver.define('reviewNote', async ({ payload, context }) => {
  const issueKey = payload?.issueKey || context.extension?.issue?.key;
  await assertUserCanViewIssue(issueKey);
  const ctx = await kvs.get(`review-ctx:${issueKey}:${context.accountId}`);
  if (!ctx) throw new Error('Open the Review Room first.');
  const record = await saveReviewNote(issueKey, context.accountId, ctx.fingerprint, payload?.note);
  return { review: summarizeReview(record, ctx.fingerprint) };
});

/* --------------------------- Change Autopilot --------------------------- */

resolver.define('cabStart', async ({ payload }) => {
  await assertJiraAdmin();
  return startCabScan(payload?.projectKey);
});

resolver.define('cabStep', async () => {
  await assertJiraAdmin();
  return cabScanStep(await getConfig());
});

resolver.define('cabPublish', async () => {
  await assertJiraAdmin();
  return publishCabAgenda((await getConfig()).auditSpaceKey);
});

/* ----------------------------- Code evidence ----------------------------- */

/** How CI should deliver signed attestations, and whether a secret exists. */
resolver.define('codeIntakeInfo', async () => {
  await assertJiraAdmin();
  return {
    property: ATTESTATION_PROPERTY,
    hasSecret: Boolean(await getIntakeSecret()),
    providers: PROVIDERS,
    rotations: (await getSecretLog()).slice(-10).reverse(),
  };
});

/**
 * Generate (or rotate) the signing secret. It is returned ONCE so the admin
 * can put it in the CI system; VaultGate never shows it again. The old
 * secret stops working immediately: attestations signed with it fail
 * verification until CI sends them again.
 */
resolver.define('codeRotateSecret', async ({ context }) => {
  await assertJiraAdmin();
  const secret = randomBytes(32).toString('hex');
  await setIntakeSecret(secret);
  await logSecretRotation(context.accountId);
  return { secret };
});

/* --------------------------- Auditor Autopilot --------------------------- */

const MAX_CSV_CHARS = 100000;

/** Parse + answer an auditor request list. Fixed rules only, no AI. */
async function runAuditorRequests(payload) {
  const csv = String(payload?.csv || '');
  if (csv.length > MAX_CSV_CHARS) throw new Error(`The request list is too long (max ${MAX_CSV_CHARS} characters).`);
  const parsed = parseRequests(csv);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const receipts = await loadAllReceipts();
  const result = answerRequests(parsed.requests, receipts, { breakGlassLog: await getBreakGlassLog(), states: await loadStates() });
  return { ok: true, result, receipts };
}

resolver.define('auditorAnswer', async ({ payload }) => {
  await assertJiraAdmin();
  const run = await runAuditorRequests(payload);
  if (!run.ok) return run;
  // The screen only needs the answers, not the full chain.
  return { ok: true, totals: run.result.totals, chain: run.result.chain, answers: run.result.answers.map(({ receipts, ...a }) => ({ ...a, receipts: receipts.map(({ controls, ...r }) => r) })) };
});

resolver.define('auditorPublish', async ({ payload }) => {
  await assertJiraAdmin();
  const run = await runAuditorRequests(payload);
  if (!run.ok) return run;
  const name = String(payload?.name || '').trim().slice(0, 80) || `Audit request response ${new Date().toISOString().slice(0, 10)}`;
  const pack = buildRequestPack(name, run.result, run.receipts);
  const config = await getConfig();
  const page = await upsertPage(config.auditSpaceKey, 'auditor-page', `VaultGate audit response: ${name}`, requestPageBody(name, run.result, pack.packFingerprint), name);
  const attached = await attachJson(page.pageId, 'vaultgate-audit-response.json', pack);
  return { ok: true, ...page, attached, packFingerprint: pack.packFingerprint, totals: run.result.totals };
});

/** F9: scorecard + audit pack (shown in the admin page, copyable). */
resolver.define('getAudit', async ({ payload }) => {
  await assertJiraAdmin();
  const receipts = await loadAllReceipts();
  const log = await getBreakGlassLog();
  const scorecard = buildScorecard(receipts, log, payload?.period);
  return { scorecard, pack: JSON.stringify(buildAuditPack(receipts, log, scorecard), null, 2) };
});

/** F9: publish the scorecard page (+ attached pack) to Confluence. */
resolver.define('publishAudit', async ({ payload }) => {
  await assertJiraAdmin();
  const config = await getConfig();
  const receipts = await loadAllReceipts();
  const log = await getBreakGlassLog();
  const scorecard = buildScorecard(receipts, log, payload?.period);
  return publishAuditRoom(config.auditSpaceKey, scorecard, buildAuditPack(receipts, log, scorecard));
});

/** F17: settings are PROPOSED; a second admin must approve (see lib/governance.js). */
resolver.define('saveSettings', async ({ payload, context }) => {
  await assertJiraAdmin();
  return proposeChange(payload || {}, context.accountId, 'Settings change');
});

resolver.define('approveSettings', async ({ payload, context }) => {
  await assertJiraAdmin();
  return approveChange(payload?.id, context.accountId);
});

resolver.define('rejectSettings', async ({ payload }) => {
  await assertJiraAdmin();
  return rejectChange(payload?.id);
});

/** Custom rule pack: check a rule file and preview what it would change. Admin only; changes nothing. */
resolver.define('previewRuleFile', async ({ payload }) => {
  await assertJiraAdmin();
  const current = await getConfig();
  const parsed = parseRuleFile(payload?.text, current);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const changes = diffConfig(current, normalizeConfig(parsed.next, current));
  return { ok: true, name: parsed.name, sha256: parsed.sha256, items: explainChanges(changes), nothingChanged: !changes.length };
});

/** Custom rule pack: propose it as a settings change (second admin + receipt chain). Re-checked here, never trusted from the preview. */
resolver.define('applyRuleFile', async ({ payload, context }) => {
  await assertJiraAdmin();
  const parsed = parseRuleFile(payload?.text, await getConfig());
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  return { ok: true, ...(await proposeChange(parsed.next, context.accountId, `Custom rule pack "${parsed.name}" (SHA-256 ${parsed.sha256.slice(0, 16)})`)) };
});

/** Ready-to-edit rule file template. */
resolver.define('ruleFileTemplate', async () => {
  await assertJiraAdmin();
  return { text: JSON.stringify(RULE_FILE_TEMPLATE, null, 2) };
});

/** F18: one-click rule packs (also a proposed settings change). */
resolver.define('setPack', async ({ payload, context }) => {
  await assertJiraAdmin();
  const config = await getConfig();
  const next = payload?.on ? applyPack(config, payload.packId) : removePack(config, payload.packId);
  return proposeChange(next, context.accountId, `${payload?.on ? 'Switch on' : 'Switch off'} rule pack ${payload.packId}`);
});

/** F18: rule change radar — approve/reject task drafts; acknowledge alerts. */
resolver.define('approveDraft', async ({ payload, context }) => {
  await assertJiraAdmin();
  return approveDraft(payload?.id, context.accountId);
});

resolver.define('rejectDraft', async ({ payload, context }) => {
  await assertJiraAdmin();
  return rejectDraft(payload?.id, context.accountId);
});

resolver.define('markAlert', async ({ payload }) => {
  await assertJiraAdmin();
  return markAlert(String(payload?.pageId), Number(payload?.version), payload?.status === 'DONE' ? 'DONE' : 'SEEN');
});

/** F16: replay scan, run in small steps by the admin page. */
resolver.define('replayStart', async ({ payload }) => {
  await assertJiraAdmin();
  return startReplay(90, payload?.projectKey || '');
});

resolver.define('replayStep', async () => {
  await assertJiraAdmin();
  return replayStep(await getConfig());
});

/** F21: access cleanup. */
resolver.define('accessScan', async ({ payload }) => {
  await assertJiraAdmin();
  return scanProjectAccess(payload?.projectKey, await getConfig());
});

resolver.define('accessRemove', async ({ payload, context }) => {
  await assertJiraAdmin();
  const { projectKey, roleId, accountId } = payload || {};
  await removeRole(projectKey, roleId, accountId);
  const log = (await kvs.get('access-log')) || [];
  log.push({ projectKey, roleId, accountId, removedBy: context.accountId, at: new Date().toISOString() });
  await kvs.set('access-log', log.slice(-500));
  return { removed: true };
});

/** F24: repeatable random sample + proof pack for auditors. */
resolver.define('getSample', async ({ payload }) => {
  await assertJiraAdmin();
  const receipts = await loadAllReceipts();
  const sample = pickSample(receipts, payload || {});
  const pack = buildSamplePack(receipts, sample);
  return {
    population: sample.population,
    size: sample.size,
    rows: sample.receipts.map((r) => ({ seq: r.seq, issueKey: r.issueKey, summary: r.summary, approvedAt: r.approvedAt, ruleTags: r.ruleTags || [] })),
    pack: JSON.stringify(pack, null, 2),
  };
});

resolver.define('publishSample', async ({ payload }) => {
  await assertJiraAdmin();
  const config = await getConfig();
  const receipts = await loadAllReceipts();
  const sample = pickSample(receipts, payload || {});
  const pack = buildSamplePack(receipts, sample);
  const body = `<p>${sample.size} of ${sample.population} releases sampled. Seed: <code>${String(sample.seed).replace(/[<&>]/g, '')}</code>. `
    + `Rule tag: ${sample.tag ? String(sample.tag).replace(/[<&>]/g, '') : 'any'}. Period: ${sample.period}.</p><p>Proof pack attached (vaultgate-sample-pack.json).</p>`;
  const page = await upsertPage(config.auditSpaceKey, 'sample-page', 'VaultGate audit sample', body, `Sample seed ${sample.seed}`);
  return { ...page, attached: await attachJson(page.pageId, 'vaultgate-sample-pack.json', pack) };
});

/** F27: leadership risk board. */
resolver.define('getBoard', async ({ payload }) => {
  await assertJiraAdmin();
  const days = Number(payload?.days) || 30;
  return {
    ...buildBoard(await loadBoardInputs(), new Date(Date.now() - days * 86400000).toISOString()),
    days,
    weeklyLast: await kvs.get('weekly-last'),
  };
});

/** F23: the approver signs the promise (panel checklist). */
resolver.define('signPromise', async ({ payload, context }) => {
  const { issueKey, answers } = payload || {};
  await assertUserCanViewIssue(issueKey);
  const a = await assess(issueKey, await getConfig());
  await signPromise(issueKey, a.evidence.root.contentHash, context.accountId, answers);
  return { signed: true };
});

/** F22: attach the trace-back to the incident as a comment. */
resolver.define('attachTrace', async ({ payload, context }) => {
  const { issueKey } = payload || {};
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const view = await incidentView(await getIssue(issueKey), config);
  const lines = view.trace.length
    ? view.trace.map((t) => adf.paragraph(adf.bold(`${t.issueKey}`), adf.text(` — ${t.summary} · receipt #${t.receipt} · approved ${t.approvedAt.slice(0, 16).replace('T', ' ')} · risk ${t.risk || '—'}`
      + `${t.specs.length ? ` · specs ${t.specs.join(', ')}` : ''}${t.warnings.length ? ` · warnings: ${t.warnings.join(', ')}` : ''}`
      + `${t.changedAfterApproval.length ? ` · CHANGED AFTER APPROVAL: ${t.changedAfterApproval.join('; ')}` : ''} (${t.why.join(', ')})`)))
    : [adf.paragraph(adf.text('No recent VaultGate-approved release matches this incident.'))];
  await addAppComment(issueKey, [
    adf.paragraph(adf.text('🔎 '), adf.bold('VaultGate incident trace-back'), adf.text(' — recent releases touching the same system (attached by '), adf.mention(context.accountId), adf.text('):')),
    ...lines,
  ]);
  await kvs.set(`trace-attached:${issueKey}`, { at: new Date().toISOString(), by: context.accountId });
  return { attached: true, count: view.trace.length };
});

resolver.define('demoTamper', async ({ payload }) => {
  await assertJiraAdmin();
  if (!(await getConfig()).demoMode) throw new Error('Turn on demo mode first.');
  await demoTamper(Number(payload.seq));
  return verifyChain();
});

resolver.define('demoRestore', async ({ payload }) => {
  await assertJiraAdmin();
  await demoRestore(Number(payload.seq));
  return verifyChain();
});

export const handler = resolver.getDefinitions();
