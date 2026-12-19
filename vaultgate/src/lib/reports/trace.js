/**
 * F22 — Incident trace-back ("what broke, and who let it through?").
 *
 * When someone opens an outage ticket (in the Jira Service Management
 * incident project, or any issue of type "Incident"), the VaultGate panel
 * shows the most recent releases that touched the same system, each with
 * its full chain: who wrote it, who approved it, which spec version, risk,
 * warnings that were raised, and whether it changed after approval.
 * One click attaches that list to the incident as a comment.
 *
 * Matching is deterministic: shared banking areas (payments, ledger...),
 * shared components/labels and shared words in the summaries.
 */
import { matchRiskAreas } from '../rules/policy.js';

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'this', 'that', 'into', 'down', 'not', 'are', 'was', 'failing', 'error', 'errors', 'issue', 'fix', 'update', 'change', 'after', 'when']);

/** Words worth matching on. */
export function keywords(text) {
  return [...new Set(String(text || '').toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || [])].filter((w) => !STOP.has(w));
}

export function isIncident(root, config) {
  return Boolean((config.incidentProjectKey && root.projectKey === config.incidentProjectKey)
    || /incident|outage/i.test(root.issueType || ''));
}

/**
 * Pure: rank receipts against an incident.
 * @param incident  { text, components, labels, created }
 */
export function traceIncident(incident, receipts, states, config, lookbackDays = 30) {
  const incidentAt = new Date(incident.created || Date.now());
  const since = new Date(incidentAt.getTime() - lookbackDays * 86400000).toISOString();
  const areas = new Set(matchRiskAreas({ root: { text: incident.text, labels: incident.labels, components: incident.components } }, config).map((a) => a.name));
  const words = new Set(keywords(incident.text));
  const tags = new Set([...(incident.components || []), ...(incident.labels || [])].map((x) => String(x).toLowerCase()));

  return receipts
    .filter((r) => r.kind !== 'CONFIG_CHANGE' && r.kind !== 'BYPASS' && r.kind !== 'SELF_TEST' && r.kind !== 'REDACTION' && r.approvedAt >= since && r.approvedAt <= incidentAt.toISOString())
    .map((r) => {
      const rAreas = (r.risk?.reasons || []).map((x) => (x.match(/^Touches (.+?) \(/) || [])[1]).filter(Boolean);
      const sharedAreas = rAreas.filter((a) => areas.has(a));
      const sharedWords = keywords(`${r.summary} ${(r.evidence?.pages || []).map((p) => p.title).join(' ')}`).filter((w) => words.has(w));
      const sharedTags = (r.tags || []).filter((t) => tags.has(String(t).toLowerCase()));
      const score = sharedAreas.length * 3 + sharedTags.length * 2 + sharedWords.length;
      const state = states[r.issueKey];
      return {
        issueKey: r.issueKey,
        summary: r.summary,
        receipt: r.seq,
        approvedAt: r.approvedAt,
        approvers: r.signoffs || [r.approverId],
        authors: r.evidence?.involved || [],
        specs: (r.evidence?.pages || []).filter((p) => p.ok).map((p) => `"${p.title}" v${p.version}`),
        risk: r.risk?.level || null,
        kind: r.kind || 'NORMAL',
        warnings: (r.warnings || []).map((w) => w.title),
        state: state?.state || null,
        changedAfterApproval: (state?.drift || []).map((d) => d.summary),
        why: [...sharedAreas.map((a) => `same system: ${a}`), ...sharedTags.map((t) => `same component: ${t}`), ...(sharedWords.length ? [`shared words: ${sharedWords.slice(0, 4).join(', ')}`] : [])],
        score,
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.approvedAt < b.approvedAt ? 1 : -1))
    .slice(0, 5);
}
