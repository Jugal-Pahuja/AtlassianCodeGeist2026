/**
 * Change Autopilot — the CAB agenda builder.
 *
 * CAB agenda: looks at every OPEN ticket in a project, runs the normal
 * VaultGate assessment on each and sorts it into its lane (see autopilot.js).
 * The NORMAL ones become the agenda for the Change Advisory Board; the
 * STANDARD ones are listed for visibility only.
 *
 * Work is done in small steps (a few tickets per call) so no single function
 * call can time out, exactly like the replay scan:
 *   startCabScan() -> queue of ticket keys
 *   cabScanStep()  -> assesses the next few, saves results
 *
 * Zero tolerance: a ticket VaultGate could not assess is NOT dropped. It is
 * listed as "Could not check" in the NORMAL (CAB) section, so a human sees it.
 */
import { kvs } from '@forge/kvs';
import { searchIssues, jqlString } from '../atlassian/jira.js';
import { assess } from '../rules/gate.js';
import { cabAgendaBody } from './autopilot.js';
import { upsertPage } from '../record/audit.js';

const KEY = 'cab-scan';
const PER_STEP = 3;
const MAX_TICKETS = 40;

/** Start a scan of open tickets in one project. */
export async function startCabScan(projectKey) {
  const key = String(projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(key)) throw new Error('Enter a valid Jira project key, e.g. PAY.');
  const found = await searchIssues(`project = ${jqlString(key)} AND statusCategory != Done ORDER BY updated DESC`, ['summary'], MAX_TICKETS);
  const state = { projectKey: key, startedAt: new Date().toISOString(), queue: found.map((i) => i.key), items: [], done: found.length === 0 };
  await kvs.set(KEY, state);
  return state;
}

/** Assess the next few tickets. */
export async function cabScanStep(config) {
  const state = await kvs.get(KEY);
  if (!state || state.done) return state;
  const batch = state.queue.splice(0, PER_STEP);
  const items = await Promise.all(batch.map(async (issueKey) => {
    try {
      const a = await assess(issueKey, config);
      const cab = config.cabMembers || [];
      const checks = a.precheck?.checks || [];
      return {
        issueKey,
        summary: a.evidence.root.summary,
        risk: a.risk.level,
        lane: a.lane.lane,
        template: a.lane.template?.name || null,
        reasons: a.lane.reasons,
        readiness: `${checks.filter((c) => c.ok).length}/${checks.length} checks`,
        signoffs: a.signoffs.length,
        needed: a.risk.needed,
        cabSigned: a.signoffs.some((s) => cab.includes(s.accountId)),
      };
    } catch (error) {
      console.warn(`VaultGate CAB scan: ${issueKey}: ${error.message}`);
      return {
        issueKey, summary: '', risk: 'UNKNOWN', lane: 'NORMAL', template: null,
        reasons: ['Could not check this ticket, so it is treated as NOT cleared and needs CAB review.'],
        readiness: 'unknown', signoffs: 0, needed: 0, cabSigned: false, error: true,
      };
    }
  }));
  state.items.push(...items);
  state.done = state.queue.length === 0;
  await kvs.set(KEY, state);
  return state;
}

export async function getCabScan() {
  return kvs.get(KEY);
}

/** Publish the finished agenda as a Confluence page in the Audit Room space. */
export async function publishCabAgenda(spaceKey) {
  const state = await kvs.get(KEY);
  if (!state?.done) throw new Error('Build the agenda first.');
  const at = new Date().toISOString();
  return upsertPage(spaceKey, 'cab-page', `VaultGate CAB agenda: ${state.projectKey}`, cabAgendaBody(state.items, at), `CAB agenda ${at.slice(0, 10)}`);
}
