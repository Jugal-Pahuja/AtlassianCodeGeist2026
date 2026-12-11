/**
 * In-memory fakes for Forge storage (@forge/kvs) and the Jira/Confluence
 * REST APIs (@forge/api), so the real VaultGate handlers can be run
 * end-to-end in plain Node without a Jira site.
 */

/* ------------------------------- KVS fake ------------------------------- */

export function createKvs() {
  const store = new Map();
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const kvs = {
    store,
    async get(key) { return clone(store.get(key)); },
    async set(key, value, options) {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error(`Key ${key} already exists`);
      store.set(key, clone(value));
    },
    async delete(key) { store.delete(key); },
    // Encrypted secret storage (kvs.setSecret / getSecret) — kept separately.
    secrets: new Map(),
    async setSecret(key, value) { kvs.secrets.set(key, clone(value)); },
    async getSecret(key) { return clone(kvs.secrets.get(key)); },
    async deleteSecret(key) { kvs.secrets.delete(key); },
    query() {
      const state = { prefix: '', limit: 100, cursor: 0 };
      const q = {
        where(_field, cond) { state.prefix = cond.begins; return q; },
        limit(n) { state.limit = n; return q; },
        cursor(c) { state.cursor = Number(c); return q; },
        async getMany() {
          const keys = [...store.keys()].filter((k) => k.startsWith(state.prefix)).sort();
          const slice = keys.slice(state.cursor, state.cursor + state.limit);
          const next = state.cursor + state.limit < keys.length ? String(state.cursor + state.limit) : undefined;
          return { results: slice.map((key) => ({ key, value: clone(store.get(key)) })), nextCursor: next };
        },
      };
      return q;
    },
    transact() {
      const ops = [];
      const tx = {
        set(key, value) { ops.push(() => store.set(key, clone(value))); return tx; },
        delete(key) { ops.push(() => store.delete(key)); return tx; },
        async execute() { ops.forEach((op) => op()); },
      };
      return tx;
    },
  };
  return kvs;
}

export const WhereConditions = { beginsWith: (p) => ({ begins: p }) };

/* ------------------------- Jira / Confluence fake ------------------------- */

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/**
 * A tiny fake site. `site` holds issues, changelogs, remote links, pages
 * and records every write (comments, properties) for assertions.
 */
export function createSite() {
  const site = {
    issues: {},
    changelogs: {},
    remoteLinks: {},
    pages: {}, // id -> { title, versions: [{ number, authorId, createdAt, body }] }
    assignable: [],
    admins: new Set(),
    viewers: null, // null = everyone can view
    comments: [],
    properties: {},
    created: [],          // issues created by the app (break-glass review tickets)
    links: [],            // issue links created
    counts: {},           // JQL substring -> count for approximate-count
    issueTypes: [{ id: '3', name: 'Task', subtask: false }, { id: '5', name: 'Sub-task', subtask: true }],
    spaces: { AUD: '900' },
    confluencePages: {},  // pages created by the app
    attachments: [],
    rejectDuedate: false,
    currentUser: null, // accountId used for asUser() calls
    // Part C/D
    searchResults: {},    // JQL substring -> [issue keys]
    searches: [],
    users: {},            // accountId -> { accountId, accountType, active, displayName }
    roles: {},            // roleId -> { name, members: [accountId] }
    roleRemovals: [],
    // Permission checks for asUser() calls:
    privateIssues: {},    // issue key -> [accountIds who may see it] (missing = everyone)
    projectBrowsers: {},  // project key -> [accountIds who may browse it] (missing = everyone)
    searchesAs: [],       // 'user' | 'app' for each search
  };

  function jira(path, opts = {}, asUser = false) {
    const url = new URL(path, 'https://site');
    const p = decodeURIComponent(url.pathname);
    let m;
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)$/))) {
      const issue = site.issues[m[1]];
      if (!issue) return json(404, { errorMessages: ['not found'] });
      if (asUser && site.viewers && !site.viewers.has(site.currentUser)) return json(404, {});
      return json(200, issue);
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/))) {
      const values = site.changelogs[m[1]] || [];
      return json(200, { values, isLast: true });
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/remotelink$/))) {
      return json(200, site.remoteLinks[m[1]] || []);
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/)) && opts.method === 'POST') {
      site.comments.push({ issueKey: m[1], asUser, by: asUser ? site.currentUser : 'app', body: JSON.parse(opts.body).body });
      return json(201, {});
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/)) && (!opts.method || opts.method === 'GET')) {
      const value = site.properties[`${m[1]}:${m[2]}`];
      return value === undefined ? json(404, {}) : json(200, { key: m[2], value });
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/)) && opts.method === 'PUT') {
      site.properties[`${m[1]}:${m[2]}`] = JSON.parse(opts.body);
      return json(200, {});
    }
    // Workflow transitions: every status can move to every other status
    // (like a simplified workflow). Moves are recorded for assertions.
    if ((m = p.match(/^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/))) {
      const names = ['Backlog', 'Ready for approval', 'In Progress', 'Approved', 'Done'];
      const transitions = names.map((name, i) => ({ id: String(100 + i), name, to: { name } }));
      if (opts.method === 'POST') {
        const id = JSON.parse(opts.body).transition.id;
        const t = transitions.find((x) => x.id === id);
        (site.moves = site.moves || []).push({ issueKey: m[1], to: t.to.name });
        const target = site.issues[m[1]];
        if (target) target.fields.status = { name: t.to.name, statusCategory: { key: t.to.name === 'Done' ? 'done' : 'indeterminate' } };
        return json(204, {});
      }
      return json(200, { transitions });
    }
    if (p === '/rest/api/3/user/assignable/search') {
      return json(200, site.assignable);
    }
    if (p === '/rest/api/3/search/approximate-count' && opts.method === 'POST') {
      const { jql } = JSON.parse(opts.body);
      const hit = Object.entries(site.counts).find(([needle]) => jql.includes(needle));
      return json(200, { count: hit ? hit[1] : 0 });
    }
    if ((m = p.match(/^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/))) {
      return json(200, { issueTypes: site.issueTypes });
    }
    if (p === '/rest/api/3/issue' && opts.method === 'POST') {
      const { fields } = JSON.parse(opts.body);
      if (site.rejectDuedate && fields.duedate) return json(400, { errors: { duedate: 'not on screen' } });
      const key = `${fields.project.key}-${900 + site.created.length}`;
      site.created.push({ key, fields });
      site.issues[key] = { key, id: String(90000 + site.created.length), fields: { ...fields, status: { name: 'To Do', statusCategory: { key: 'new' } }, project: fields.project, created: new Date().toISOString(), issuelinks: [], subtasks: [] } };
      return json(201, { key, id: site.issues[key].id });
    }
    if (p === '/rest/api/3/issueLink' && opts.method === 'POST') {
      site.links.push(JSON.parse(opts.body));
      return json(201, {});
    }
    // Part C/D: JQL search (returns site.searchResults[needle] for the first needle found in the JQL).
    if (p === '/rest/api/3/search/jql' && opts.method === 'POST') {
      const { jql } = JSON.parse(opts.body);
      site.searches.push(jql);
      site.searchesAs.push(asUser ? 'user' : 'app');
      const hit = Object.entries(site.searchResults).find(([needle]) => jql.includes(needle));
      // Searching as a user only returns issues that user may see.
      const keys = (hit ? hit[1] : []).filter((k) => !asUser || !site.privateIssues[k] || site.privateIssues[k].includes(site.currentUser));
      return json(200, { issues: keys.map((k) => site.issues[k] || { key: k, fields: { summary: k } }), isLast: true });
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)$/)) && (!opts.method || opts.method === 'GET')) {
      const allowed = site.projectBrowsers[m[1]];
      if (asUser && allowed && !allowed.includes(site.currentUser)) return json(404, {});
      return json(200, { key: m[1] });
    }
    if (p === '/rest/api/3/user') {
      const u = site.users[url.searchParams.get('accountId')];
      return u ? json(200, u) : json(404, {});
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/role$/))) {
      return json(200, Object.fromEntries(Object.entries(site.roles).map(([id, r]) => [r.name, `https://site/rest/api/3/project/${m[1]}/role/${id}`])));
    }
    if ((m = p.match(/^\/rest\/api\/3\/project\/([^/]+)\/role\/(\d+)$/))) {
      const role = site.roles[m[2]];
      if (!role) return json(404, {});
      if (opts.method === 'DELETE') {
        const who = url.searchParams.get('user');
        role.members = role.members.filter((x) => x !== who);
        site.roleRemovals.push({ project: m[1], roleId: m[2], accountId: who, asUser });
        return json(204, {});
      }
      return json(200, { name: role.name, actors: role.members.map((accountId) => ({ actorUser: { accountId } })) });
    }
    if (p === '/rest/api/3/serverInfo') return json(200, { baseUrl: 'https://bank.atlassian.net' });
    if (p === '/rest/api/3/mypermissions') {
      return json(200, { permissions: { ADMINISTER: { havePermission: site.admins.has(site.currentUser) } } });
    }
    return json(404, { error: `fake: no route for ${p}` });
  }

  function confluence(path, opts = {}) {
    const url = new URL(path, 'https://site');
    const p = decodeURIComponent(url.pathname);
    let m;
    if (p === '/wiki/api/v2/spaces') {
      const key = url.searchParams.get('keys');
      // No "keys" filter = list every space (admin space picker).
      if (!key) return json(200, { results: Object.entries(site.spaces).map(([k, id]) => ({ id, key: k, name: `${k} space` })) });
      return json(200, { results: site.spaces[key] ? [{ id: site.spaces[key], key }] : [] });
    }
    if (p === '/wiki/api/v2/pages' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      const id = String(5000 + Object.keys(site.confluencePages).length);
      site.confluencePages[id] = { ...body, version: 1 };
      return json(200, { id, _links: { base: 'https://bank.atlassian.net/wiki', webui: `/spaces/AUD/pages/${id}` } });
    }
    if ((m = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/)) && site.confluencePages[m[1]]) {
      const page = site.confluencePages[m[1]];
      if (opts.method === 'PUT') {
        const body = JSON.parse(opts.body);
        site.confluencePages[m[1]] = { ...page, ...body, version: body.version.number };
      }
      return json(200, { id: m[1], title: site.confluencePages[m[1]].title, version: { number: site.confluencePages[m[1]].version }, body: { storage: { value: site.confluencePages[m[1]].body?.value || '' } }, _links: { base: 'https://bank.atlassian.net/wiki', webui: `/spaces/AUD/pages/${m[1]}` } });
    }
    if ((m = p.match(/^\/wiki\/rest\/api\/content\/(\d+)\/child\/attachment$/))) {
      const file = opts.body.get('file');
      site.attachments.push({ pageId: m[1], name: file.name, text: file });
      return json(200, {});
    }
    if ((m = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)\/versions$/))) {
      const page = site.pages[m[1]];
      if (!page) return json(404, {});
      const results = [...page.versions].reverse().map((v) => ({ number: v.number, authorId: v.authorId, createdAt: v.createdAt }));
      return json(200, { results, _links: {} });
    }
    if ((m = p.match(/^\/wiki\/api\/v2\/pages\/(\d+)$/))) {
      const page = site.pages[m[1]];
      if (!page) return json(404, {});
      const wanted = url.searchParams.get('version');
      const v = wanted ? page.versions.find((x) => x.number === Number(wanted)) : page.versions[page.versions.length - 1];
      if (!v) return json(404, {});
      return json(200, {
        id: m[1],
        title: page.title,
        version: { number: v.number, authorId: v.authorId, createdAt: v.createdAt },
        body: { storage: { value: v.body } },
        _links: { webui: `/spaces/RISK/pages/${m[1]}` },
      });
    }
    return json(404, { error: `fake: no route for ${p}` });
  }

  const requester = (asUser) => ({
    requestJira: async (path, opts) => jira(String(path), opts, asUser),
    requestConfluence: async (path, opts) => confluence(String(path), opts),
  });

  const api = {
    asApp: () => requester(false),
    asUser: () => requester(true),
    // Same behaviour as the real `route` tag: interpolated values are URL-encoded.
    route: (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
  };

  return { site, api };
}

/** Fake Teamwork Graph SDK: records every setObjects call. */
export const fakeGraph = {
  calls: [],
  async setObjects(request) {
    fakeGraph.calls.push(request);
    return { success: true, results: { accepted: request.objects.map((o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } })), rejected: [] } };
  },
};

/** Fake @forge/resolver: collects definitions so tests can call them directly. */
export class FakeResolver {
  constructor() { this.defs = {}; }
  define(key, fn) { this.defs[key] = fn; }
  getDefinitions() { return this.defs; }
}
