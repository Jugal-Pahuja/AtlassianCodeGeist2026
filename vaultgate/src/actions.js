/**
 * F8 / F9 / F11 — tools for AI assistants.
 *
 * Each function below is a Forge `action`. The same actions are:
 *   - exposed to Claude Code / Cursor / any MCP client through the
 *     `rovo:mcp` module (F8 "AI Coding Assistant Guard"), and
 *   - given to the VaultGate Rovo agent (F9 audit Q&A, F11 approver finder).
 *
 * Safety rules (from the Forge docs): inputs are written by an AI and can be
 * wrong, so WHO is asking always comes from `context.principal`, never from
 * inputs, and every issue is checked as the user before anything is read.
 * No Forge LLM is used: all answers are computed by fixed rules.
 */
import { kvs } from '@forge/kvs';
import { getConfig } from './lib/rules/config.js';
import { assess, decide } from './lib/rules/gate.js';
import { getState } from './lib/rules/state.js';
import { getReceiptsForIssue, loadAllReceipts, isReleaseReceipt, getReceipt, computeReceiptHash, verifyChain, GENESIS } from './lib/record/receipts.js';
import { CONTROLS, FRAMEWORK_NOTE, controlFor } from './lib/rules/controls.js';
import { parseRuleFile } from './lib/record/rulefile.js';
import { diffConfig, explainChanges, SETTINGS_KEY } from './lib/record/governance.js';
import { normalizeConfig } from './lib/rules/config.js';
import { checkAnchor } from './lib/record/anchor.js';
import { templateLabel } from './lib/change/autopilot.js';
import { parseRequests, answerRequests } from './lib/record/auditor.js';
import { loadStates } from './lib/reports/board.js';
import { matchProtectedPaths } from './lib/rules/policy.js';
import { findApprovers, handoverNote } from './lib/change/approvers.js';
import { findBuddyRings } from './lib/reports/insights.js';
import { buildScorecard, searchReceipts, pickSample } from './lib/record/audit.js';
import { registerCommit, reportDeployment } from './lib/change/shipcheck.js';
import { findAffectedReleases, draftTasks } from './lib/reports/radar.js';
import { getBreakGlassLog } from './lib/change/breakglass.js';
import { assertUserCanViewIssue, assertJiraAdmin, searchIssuesAsUser } from './lib/atlassian/jira.js';

const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

/** Issue key from the inputs, falling back to the issue the user is looking at. */
function issueKeyFrom(payload) {
  const fromInput = String(payload?.issueKey || '').trim().toUpperCase();
  if (KEY_RE.test(fromInput)) return fromInput;
  const fromContext = String(payload?.context?.jira?.issueKey || '');
  if (KEY_RE.test(fromContext)) return fromContext;
  throw new Error('Please give a Jira issue key such as PAY-12.');
}

const who = (context) => context?.principal?.accountId || null;

/** Split "a, b\nc" into a clean list. */
const splitList = (value) => String(value || '').split(/[,\n]/).map((f) => f.trim()).filter(Boolean);

/** Wrap a handler so errors come back as a readable answer instead of a crash. */
const safe = (fn) => async (payload, context) => {
  try {
    return await fn(payload || {}, context || {});
  } catch (error) {
    return { ok: false, error: error.message };
  }
};

/** "Is this release cleared to ship?" — YES/NO with the receipt. */
export const checkRelease = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const state = await getState(issueKey);
  // Release approvals only: a BYPASS record is never an approval.
  const receipts = (await getReceiptsForIssue(issueKey)).filter(isReleaseReceipt);
  const latest = state?.state === 'REOPENED' ? null : receipts[receipts.length - 1];
  const cleared = state?.state === 'CLEARED' || state?.state === 'TEMPORARY';

  // Also answer "could *I* approve it?" for the person asking.
  const a = await assess(issueKey, config);
  const me = who(context);
  const mine = me ? decide(a, me, config) : null;

  return {
    ok: true,
    issueKey,
    clearedToShip: cleared ? 'YES' : 'NO',
    state: state?.state || 'NOT_APPROVED',
    temporary: state?.state === 'TEMPORARY' ? `Emergency override — review ticket ${state.reviewKey}` : undefined,
    receipt: latest ? {
      number: latest.seq, fingerprint: latest.hash, approvedAt: latest.approvedAt, approvers: latest.signoffs || [latest.approverId],
    } : null,
    drift: (state?.drift || []).map((d) => d.summary),
    risk: { level: a.risk.level, reasons: a.risk.reasons, signoffsNeeded: a.risk.needed },
    precheck: a.precheck.checks.map((c) => `${c.ok ? 'OK' : 'MISSING'}: ${c.title}${c.ok ? '' : ` — ${c.fix}`}`),
    // eligible = you are independent (your sign-off counts, even if more are needed).
    canYouApprove: mine ? { allowed: mine.allowed, eligible: mine.allowed || mine.reason === 'QUORUM' || mine.reason === 'CAB', why: mine.message } : undefined,
    bypassed: state?.state === 'BYPASSED' ? 'This ticket reached an approval status WITHOUT the VaultGate check. It is not a valid approval.' : undefined,
    sentBackForReapproval: state?.state === 'REOPENED' ? 'Changed after approval and sent back. It needs a fresh independent approval.' : undefined,
    lane: config.changeAutopilot ? a.lane.lane : undefined,
    codeEvidence: a.evidence.code?.available
      ? `${a.evidence.code.prs.length} pull request(s); ${a.evidence.code.findings.length ? 'code review NOT independent' : 'code review independent'}`
      : (a.needsCode ? 'REQUIRED but missing' : 'none'),
  };
});

/* ----------------------- controls, rule files, receipts ----------------------- */

/**
 * "What does VG-CODE-1 mean?" One control (by id or block reason such as SOD),
 * or the whole catalogue. Read-only.
 */
export const explainControl = safe(async (payload) => {
  const asked = String(payload.controlId || '').trim().toUpperCase();
  if (!asked) return { ok: true, controls: Object.entries(CONTROLS).map(([id, c]) => ({ id, name: c.name, what: c.what })), note: FRAMEWORK_NOTE };
  const c = controlFor(asked);
  if (!c) return { ok: false, error: `Unknown control "${asked}". Ask without an id to list every control.` };
  return { ok: true, control: c, note: FRAMEWORK_NOTE };
});

/**
 * Check a draft rule file (admins). Says whether VaultGate would accept it and
 * what it would change. NEVER applies anything: applying is done in the admin
 * page and needs a second admin.
 */
export const checkRuleFile = safe(async (payload) => {
  await assertJiraAdmin();
  const current = await getConfig();
  const parsed = parseRuleFile(payload.ruleFile, current);
  if (!parsed.ok) return { ok: true, accepted: false, problems: parsed.errors, note: 'Nothing was applied. Fix every problem; one problem rejects the whole file.' };
  const changes = explainChanges(diffConfig(current, normalizeConfig(parsed.next, current)));
  return {
    ok: true, accepted: true, name: parsed.name, fingerprint: parsed.sha256, wouldChange: changes,
    note: 'Nothing was applied. To use it, paste it in VaultGate admin -> Change control -> Your own rule pack; a second admin must approve.',
  };
});

/**
 * "Is receipt #14 genuine?" Recomputes its fingerprint, checks the link to the
 * receipt before it, the whole chain and the Confluence anchor. Read-only.
 */
export const verifyReceipt = safe(async (payload) => {
  const seq = Number.parseInt(String(payload.receiptNumber || '').replace(/^#/, ''), 10);
  if (!Number.isInteger(seq) || seq < 1) throw new Error('Give a receipt number, for example 14.');
  const receipt = await getReceipt(seq);
  if (!receipt) return { ok: true, found: false, receiptNumber: seq, note: `Receipt #${seq} does not exist in the chain.` };
  // Only people who can see the ticket (or admins, for settings records) may inspect it.
  if (receipt.issueKey === SETTINGS_KEY || !/^[A-Z][A-Z0-9_]+-\d+$/.test(receipt.issueKey || '')) await assertJiraAdmin();
  else await assertUserCanViewIssue(receipt.issueKey);
  const previous = seq > 1 ? await getReceipt(seq - 1) : null;
  const fingerprintOk = computeReceiptHash(receipt) === receipt.hash;
  const linkOk = receipt.prevHash === (previous ? previous.hash : GENESIS);
  const chain = await verifyChain();
  let anchor = null;
  try { anchor = await checkAnchor(); } catch { anchor = null; }
  const genuine = fingerprintOk && linkOk && chain.ok;
  return {
    ok: true, found: true, receiptNumber: seq, genuine,
    kind: receipt.kind || 'NORMAL', issueKey: receipt.issueKey, approvedBy: receipt.approverId || null, approvedAt: receipt.approvedAt || null,
    fingerprint: receipt.hash, fingerprintMatches: fingerprintOk, linkedToPrevious: linkOk,
    wholeChainIntact: chain.ok, chainProblem: chain.ok ? undefined : chain.reason,
    anchoredInConfluence: anchor ? (anchor.ok && anchor.seq >= seq) : false,
    note: genuine ? 'This receipt is unchanged and correctly linked in an intact chain.' : 'This receipt can NOT be trusted as-is. See the failed checks.',
  };
});

/* --------------------------- for developers (any user) --------------------------- */

// What each VaultGate state means for the person, and what to do next.
const NEXT_STEP = {
  NOT_APPROVED: 'Not approved yet. Ask an independent person to approve it (check-release says who can).',
  CLEARED: 'Approved by an independent person. Cleared to ship.',
  TEMPORARY: 'Approved with an emergency override. A security review is due.',
  DRIFT: 'Changed after approval, so the approval no longer counts. It needs a fresh independent approval.',
  REOPENED: 'Changed after approval and sent back. It needs a fresh independent approval.',
  EXPIRED: 'The approval expired before shipping. Ask for a new approval.',
  SHIPPED: 'Shipped.',
  MISMATCH: 'The code that went live is not the code that was approved. Raise it with the release manager.',
  BYPASSED: 'It reached an approval status WITHOUT the VaultGate check. It is not a valid approval.',
};

/**
 * "What's blocking my releases?" The caller's open tickets (assigned to or
 * reported by them), searched AS THE CALLER, with VaultGate's status and the
 * next step. Read-only; uses stored status, so it is fast.
 */
export const myReleases = safe(async (payload) => {
  const project = String(payload.projectKey || '').trim().toUpperCase();
  if (project && !/^[A-Z][A-Z0-9_]{0,19}$/.test(project)) throw new Error('Give a Jira project key like PAY, or leave it empty.');
  const scope = project ? `project = "${project}" AND ` : '';
  const issues = await searchIssuesAsUser(`${scope}(assignee = currentUser() OR reporter = currentUser()) AND statusCategory != Done ORDER BY updated DESC`, ['summary', 'status'], 20);
  const releases = await Promise.all(issues.map(async (i) => {
    const st = await getState(i.key);
    const state = st?.state || 'NOT_APPROVED';
    return { issueKey: i.key, summary: i.fields?.summary || '', jiraStatus: i.fields?.status?.name || null, vaultgateState: state, nextStep: NEXT_STEP[state] || '' };
  }));
  return { ok: true, count: releases.length, releases, note: releases.length ? undefined : 'No open tickets assigned to or reported by you.' };
});

/**
 * "Why was PAY-12 sent back / flagged?" What changed after approval: which
 * spec or ticket field, which version, who, when. Read-only.
 */
export const whatChangedAfterApproval = safe(async (payload) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const st = await getState(issueKey);
  const changes = (st?.drift || []).map((d) => ({
    what: d.type === 'page' ? 'Linked spec' : 'Ticket',
    title: d.title || undefined,
    approvedVersion: d.approvedVersion || undefined,
    newVersion: d.newVersion || undefined,
    fields: d.fields || undefined,
    summary: d.summary,
    by: d.by || null,
    at: d.at,
    afterReceipt: d.receiptSeq || null,
  }));
  return {
    ok: true,
    issueKey,
    vaultgateState: st?.state || 'NOT_APPROVED',
    changedAfterApproval: changes.length > 0,
    changes,
    sentBackTo: st?.state === 'REOPENED' ? (st.movedTo || null) : undefined,
    note: changes.length ? 'The approval no longer covers these changes. An independent person must approve the current version.' : 'Nothing was changed after approval.',
  };
});

/* ----------------------- explain one release (any user) ----------------------- */

/** Change Autopilot: which lane is this release in, and why (fixed rules). */
export const getChangeLane = safe(async (payload) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const a = await assess(issueKey, config);
  const cab = config.cabMembers || [];
  return {
    ok: true,
    issueKey,
    autopilotOn: Boolean(config.changeAutopilot),
    lane: a.lane.lane,
    template: a.lane.template ? { label: templateLabel(a.lane.template.id), name: a.lane.template.name, maxRisk: a.lane.template.maxRisk } : null,
    reasons: a.lane.reasons,
    risk: a.risk.level,
    needsCabMember: Boolean(config.changeAutopilot && a.lane.needsCab),
    cabMemberSigned: a.signoffs.some((x) => cab.includes(x.accountId)),
    cabConfigured: cab.length > 0,
  };
});

/** Code evidence: who wrote and who reviewed the code, from signed attestations. */
export const getCodeEvidence = safe(async (payload) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const a = await assess(issueKey, config);
  const code = a.evidence.code || {};
  return {
    ok: true,
    issueKey,
    required: Boolean(a.needsCode),
    available: Boolean(code.available),
    pullRequests: (code.prs || []).map((p) => ({
      ref: p.ref,
      state: p.state,
      author: p.author?.accountId || p.author?.label || null,
      reviewers: (p.approvers || []).map((x) => x.accountId || x.label),
      independentReviews: p.independentApprovals,
      mergedCommit: p.mergeSha,
    })),
    problems: (code.findings || []).map((f) => f.text),
    unlinkedPeople: code.unmapped || [],
    failedVerification: (code.rejected || []).map((r) => r.reason),
    note: code.available ? undefined : (a.needsCode ? 'Signed code evidence is REQUIRED for this release and is missing.' : 'No signed code evidence on this ticket.'),
  };
});

/** Review room: how the latest approval was reviewed (from the receipt). */
export const getReviewRecord = safe(async (payload) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const latest = (await getReceiptsForIssue(issueKey)).filter(isReleaseReceipt).at(-1);
  if (!latest) return { ok: true, issueKey, approved: false, note: 'This release has not been approved yet, so there is no review record.' };
  return {
    ok: true,
    issueKey,
    approved: true,
    receipt: latest.seq,
    reviews: Object.entries(latest.reviews || {}).map(([accountId, r]) => ({
      accountId,
      openedReviewRoom: Boolean(r.opened),
      reviewedCurrentVersion: Boolean(r.current),
      sectionsViewed: r.sections || [],
      seconds: r.durationSeconds || 0,
      note: r.note || '',
    })),
    observations: (latest.reviewObservations || []).map((o) => o.text),
  };
});

/** The bank's rules, told to the AI BEFORE it writes code. */
export const getBankRules = safe(async (payload) => {
  const config = await getConfig();
  const files = splitList(payload.filePaths);
  return {
    ok: true,
    generalRules: [
      'Two-person rule: whoever wrote, edited or ASKED AN AI to write the code cannot approve it.',
      'If you are an AI assistant writing code for a person, call register-ai-change with the Jira issue key so that person is recorded as an author.',
      `Every release needs a linked ticket/spec and a rollback plan in the description${config.precheckBlocks ? ' (approval is blocked without them)' : ''}.`,
      `Bigger risk needs more independent sign-offs: ${Object.entries(config.quorum).map(([k, v]) => `${k}=${v}`).join(', ')}.`,
      'Contractors can never approve; contractor changes to payment/customer-data code need a senior full-time lead.',
      'Releases are blocked during freeze windows (month-end, salary days). Emergencies use break-glass in Jira.',
    ],
    sensitiveAreas: config.riskAreas.map((a) => `${a.name}: ${a.keywords.join(', ')}`),
    protectedPaths: config.protectedPaths.map((p) => `${p.pattern} — ${p.rule}`),
    rulesForYourFiles: files.length ? matchProtectedPaths(files, config).map((p) => `${p.pattern}: ${p.rule}`) : undefined,
  };
});

/**
 * Close the "AI loophole": record that the CALLING USER asked an AI to write
 * code for this ticket, so they count as an author and cannot approve it.
 */
export const registerAiChange = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  const requestedBy = who(context);
  if (!requestedBy) throw new Error('VaultGate could not tell who is asking. Connect your AI tool with your own Atlassian account.');
  await assertUserCanViewIssue(issueKey);
  const files = splitList(payload.files).slice(0, 100);
  const tool = String(payload.tool || 'AI assistant').slice(0, 60);
  const list = (await kvs.get(`ai-changes:${issueKey}`)) || [];
  list.push({ requestedBy, tool, files, at: new Date().toISOString() });
  await kvs.set(`ai-changes:${issueKey}`, list.slice(-50));
  const config = await getConfig();
  return {
    ok: true,
    recorded: `You are now recorded as an author of ${issueKey} (via ${tool}). You cannot approve this release.`,
    protectedPathWarnings: matchProtectedPaths(files, config).map((p) => `${p.pattern}: ${p.rule}`),
  };
});

/** F11 — best independent approvers + handover note. */
export const findApproversAction = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const a = await assess(issueKey, config);
  const rings = findBuddyRings(await loadAllReceipts(), config);
  const needed = [
    ...(a.risk.level === 'CRITICAL' ? [...config.securityApprovers, ...config.complianceApprovers] : []),
    ...(a.needsSeniorLead ? config.seniorLeads : []),
  ];
  const people = await findApprovers({
    issueKey, evidence: a.evidence, config, rings, excludeIds: [who(context)].filter(Boolean), needed,
  });
  return {
    ok: true,
    issueKey,
    fastLane: a.precheck.green && a.risk.level !== 'CRITICAL',
    signoffsNeeded: a.risk.needed,
    candidates: people.map((p) => ({ name: p.displayName, accountId: p.accountId, why: p.why })),
    handoverNote: handoverNote(a.evidence, a.risk, a.precheck),
  };
});

/** F9 — audit scorecard for a period like "2026-Q3" (Jira admins only). */
export const auditSummary = safe(async (payload) => {
  await assertJiraAdmin();
  const card = buildScorecard(await loadAllReceipts(), await getBreakGlassLog(), payload.period);
  return { ok: true, ...card };
});

/** F9 — find receipts and prove different people wrote and approved each. */
export const searchReceiptsAction = safe(async (payload) => {
  await assertJiraAdmin();
  const results = searchReceipts(await loadAllReceipts(), { text: payload.text, from: payload.from, to: payload.to });
  return { ok: true, count: results.length, allDifferentPeople: results.every((r) => r.differentPeople), results };
});

/* ------------------------------ Parts C / D ------------------------------ */

/** F28 — "Can I approve this?" instant yes/no with the reason. */
export const canIApprove = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  const me = who(context);
  if (!me) throw new Error('VaultGate could not tell who is asking.');
  await assertUserCanViewIssue(issueKey);
  const config = await getConfig();
  const d = decide(await assess(issueKey, config), me, config);
  const eligible = d.allowed || d.reason === 'QUORUM';
  return {
    ok: true,
    issueKey,
    answer: d.allowed ? 'YES' : eligible ? 'YES, your sign-off counts (more approvers needed)' : 'NO',
    reason: d.reason,
    why: d.message,
  };
});

/** F19 — CI / AI tool registers the commit that is up for approval. */
export const registerCommitAction = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const sha = await registerCommit(issueKey, payload.commitId, who(context));
  return { ok: true, recorded: `Commit ${sha} is now the code under review for ${issueKey}. It will be frozen into the approval receipt.` };
});

/** F19 — deploy pipeline reports what actually went live. */
export const reportDeploymentAction = safe(async (payload, context) => {
  const issueKey = issueKeyFrom(payload);
  await assertUserCanViewIssue(issueKey);
  const result = await reportDeployment({ issueKey, commitId: payload.commitId, environment: payload.environment, by: who(context) });
  return { ok: true, verdict: result.verdict, deployed: result.sha, approved: result.approvedCommit, receipt: result.receiptSeq, repeat: Boolean(result.repeat), reports: result.reports };
});

/** F18 — open releases affected by a rule change. */
export const findAffectedReleasesAction = safe(async (payload) => {
  const releases = await findAffectedReleases(payload.keywords, payload.projectKey);
  return { ok: true, count: releases.length, releases };
});

/** F18 — save DRAFT Jira tasks for a rule change. A Jira admin must approve them in VaultGate. */
export const draftRuleTasksAction = safe(async (payload, context) => {
  const draft = await draftTasks({ ...payload, by: who(context) });
  return { ok: true, draftId: draft.id, todos: draft.todos, note: 'Draft saved. Nothing was created yet: a Jira admin must approve it on the VaultGate admin page (Rule change radar).' };
});

/** Auditor Autopilot: answer an auditor's request list (CSV), fixed rules only. Jira admins only. */
export const answerAuditRequestsAction = safe(async (payload) => {
  await assertJiraAdmin();
  const parsed = parseRequests(String(payload.requests || '').slice(0, 100000));
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const result = answerRequests(parsed.requests, await loadAllReceipts(), { breakGlassLog: await getBreakGlassLog(), states: await loadStates() });
  return {
    ok: true,
    totals: result.totals,
    chainIntact: result.chain.ok,
    answers: result.answers.map((x) => ({
      id: x.id,
      status: x.status,
      askedFor: [x.keyword, x.period, x.tag, x.project].filter(Boolean).join(' · '),
      receipts: x.receipts.map((r) => `#${r.seq} ${r.issueKey}`),
      finding: x.note,
      failedControls: x.receipts.flatMap((r) => r.failed.map((f) => `#${r.seq}: ${f}`)),
    })),
  };
});

/** Approvals that skipped VaultGate (BYPASS records). Jira admins only. */
export const listBypassesAction = safe(async () => {
  await assertJiraAdmin();
  const bypasses = (await loadAllReceipts()).filter((r) => r.kind === 'BYPASS');
  return {
    ok: true,
    count: bypasses.length,
    bypasses: bypasses.slice(-25).reverse().map((r) => ({ record: r.seq, issueKey: r.issueKey, movedBy: r.approverId, at: r.approvedAt, toStatus: r.transition?.to || null })),
  };
});

/** F24 — repeatable random audit sample (Jira admins only). */
export const pickAuditSampleAction = safe(async (payload) => {
  await assertJiraAdmin();
  const sample = pickSample(await loadAllReceipts(), { size: payload.size, seed: payload.seed, tag: payload.ruleTag, period: payload.period });
  return {
    ok: true,
    population: sample.population,
    size: sample.size,
    seed: sample.seed,
    releases: sample.receipts.map((r) => ({ receipt: r.seq, issueKey: r.issueKey, approvedAt: r.approvedAt, ruleTags: r.ruleTags || [], fingerprint: r.hash })),
  };
});
