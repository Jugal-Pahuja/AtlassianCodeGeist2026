/**
 * F21 — Access cleanup ("old keys from old jobs").
 *
 * In Jira, approval rights come from project roles (Administrators,
 * Developers, approvers...). People keep those roles long after they move
 * teams or leave. This scan lists, per project, everyone in a role who:
 *   - has a deactivated account (left the company), or
 *   - has done no work in that project for `accessInactiveDays` days
 *     (moved teams / no longer involved).
 * A Jira admin can remove the role in one click. The removal runs AS THAT
 * ADMIN (asUser), so Jira itself checks they are allowed to do it.
 */
import { asApp, asUser, route } from '@forge/api';
import { getUser, countIssues, jqlString } from './jira.js';

const MAX_PEOPLE = 40;

/** Role id from a role URL like .../project/PAY/role/10002 */
const roleIdFrom = (url) => (String(url).match(/\/role\/(\d+)/) || [])[1];

/** Pure: why should this person's access be reviewed? (null = fine) */
export function accessFinding(user, recentWork, inactiveDays) {
  if (user && user.active === false) return 'Account is deactivated (left the company) but still holds this role.';
  if (recentWork === 0) return `No work in this project for ${inactiveDays}+ days (moved teams or no longer involved).`;
  return null;
}

export async function scanProjectAccess(projectKey, config) {
  const key = String(projectKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+$/.test(key)) throw new Error('Enter a project key such as PAY.');
  const res = await asApp().requestJira(route`/rest/api/3/project/${key}/role`);
  if (!res.ok) throw new Error(`Could not read roles of ${key} (${res.status}).`);
  const roles = Object.entries(await res.json()).map(([name, url]) => ({ name, id: roleIdFrom(url) })).filter((r) => r.id);

  // Who holds which role.
  const holders = new Map(); // accountId -> [{id,name}]
  for (const role of roles) {
    const r = await asApp().requestJira(route`/rest/api/3/project/${key}/role/${role.id}`);
    if (!r.ok) continue;
    for (const actor of (await r.json()).actors || []) {
      const accountId = actor.actorUser?.accountId;
      if (!accountId) continue; // groups are managed elsewhere
      holders.set(accountId, [...(holders.get(accountId) || []), role]);
    }
  }

  const people = [...holders.entries()].slice(0, MAX_PEOPLE);
  const results = await Promise.all(people.map(async ([accountId, heldRoles]) => {
    const user = await getUser(accountId);
    if (user && user.accountType && user.accountType !== 'atlassian') return null; // apps are not people
    const id = jqlString(accountId);
    let recent = null;
    try {
      recent = await countIssues(`project = ${jqlString(key)} AND (assignee = ${id} OR reporter = ${id} OR creator = ${id}) AND updated >= -${config.accessInactiveDays}d`);
    } catch (error) {
      console.warn(`VaultGate access scan: ${error.message}`);
    }
    const reason = accessFinding(user, recent, config.accessInactiveDays);
    return reason ? { accountId, displayName: user?.displayName || accountId, roles: heldRoles, reason } : null;
  }));
  return { projectKey: key, checked: people.length, findings: results.filter(Boolean), scannedAt: new Date().toISOString() };
}

/** One-click removal, done as the admin who clicked (Jira enforces permission). */
export async function removeRole(projectKey, roleId, accountId) {
  const res = await asUser().requestJira(route`/rest/api/3/project/${projectKey}/role/${roleId}?user=${accountId}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`Jira refused to remove the role (${res.status}).`);
  return { removed: true };
}
