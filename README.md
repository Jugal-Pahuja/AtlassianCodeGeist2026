<div align="center">

# 🛡️ VaultGate

### Nobody approves their own work, and everyone can prove it.

**The two-person rule for regulated releases, enforced across the Confluence spec, the Jira ticket, the code and the approval, with a tamper-evident record that auditors can verify themselves.**

Forge app · Jira + Confluence · Rovo agent, skills and actions · Atlassian MCP · Teamwork Graph · Runs on Atlassian

**Codegeist 2026 track:** Apps for Specialized Industries (finance)

</div>

---

## 🏆 For judges: VaultGate and the bonus prizes

VaultGate was built to be a strong entry for **all four bonus prizes**. Each one is a working part of the product, not a demo add-on.

| Bonus prize | What VaultGate ships | Where to look |
|---|---|---|
| **Best Agents: Rovo / assignable agents** | A `rovo:agent` called **VaultGate** with **21 actions**, **2 reusable `rovo:skill` modules**, and **22 `action` modules** that other Rovo agents can call as tools | [§ Rovo agent](#-1-best-agents-rovo-agent-skills-and-actions) |
| **Best app with Atlassian MCP** | A `rovo:mcp` server, **"VaultGate Release Guard"**, with **15 tools**, plus an **open-source `SKILL.md`** that any third-party coding agent can add | [§ Atlassian MCP](#-2-best-app-with-atlassian-mcp) |
| **Best Teamwork Graph integration** | **Writes** each release's status into the graph (`graph:connector`) **and reads** Atlassian Teams from the Teamwork Graph API (persisted Cypher queries) | [§ Teamwork Graph](#-3-best-teamwork-graph-integration) |
| **Best Marketplace published app** | Production deploy, Runs on Atlassian, privacy policy, personal data reporting, listing text, terms and support pages ready | [§ Marketplace](#-4-best-marketplace-published-app) |

> **Marketplace listing / review ticket:** _add the link here once submitted_

**5-minute tour for judges:** [Try it](#-try-it-in-5-minutes)

---

## Contents

- [The problem](#the-problem)
- [What VaultGate does](#what-vaultgate-does)
- [How a release is checked](#how-a-release-is-checked)
- Bonus prizes in detail
  - [1. Best Agents](#-1-best-agents-rovo-agent-skills-and-actions)
  - [2. Best app with Atlassian MCP](#-2-best-app-with-atlassian-mcp)
  - [3. Best Teamwork Graph integration](#-3-best-teamwork-graph-integration)
  - [4. Best Marketplace published app](#-4-best-marketplace-published-app)
- [All features](#all-features)
- [Hard locks](#hard-locks-cannot-be-switched-off)
- [Controls and frameworks](#controls-and-frameworks)
- [Try it in 5 minutes](#-try-it-in-5-minutes)
- [Install and set up](#install-and-set-up)
- [Signed code evidence from CI](#signed-code-evidence-from-ci)
- [Architecture](#architecture)
- [Security and privacy](#security-and-privacy)
- [Testing](#testing)
- [Limits and honest notes](#limits-and-honest-notes)
- [Repository layout](#repository-layout)

---

## The problem

In banking, the person who makes a change must never be the person who approves it. Regulators require it and auditors test it every year.

Jira's built-in approvals check **who is listed** on a ticket. They do not check **who actually touched the work**:

- the engineer who quietly edited the linked Confluence spec,
- the author of the parent epic,
- the developer whose pull request was "reviewed" by themselves,
- the person who asked an AI assistant to write the code.

Banks also lose weeks every audit collecting screenshots to prove that approvals were independent. Even a "six-eyes" approval can let a mistake through when nobody really looks at what they approve: in 2020, a bank wired about **$900 million** instead of a **$7.8 million** interest payment after such an approval.

## What VaultGate does

| For | VaultGate gives them |
|---|---|
| **Approvers** | A clear YES / NO on every ticket with the exact reason, and a **Review room** showing exactly what they are approving |
| **Engineers** | Readiness checks before asking for approval, and the best independent approvers to ask |
| **Change managers** | **Change Autopilot**: verified standard changes skip the weekly CAB meeting, and normal changes need a CAB member |
| **Security / risk** | Hard locks, a **bypass detector**, a live **control self-test**, and emergency overrides that are always reviewed |
| **Auditors** | **Auditor Autopilot** answers a whole evidence-request list from the receipt chain, with a pack that can be verified offline |
| **AI coding assistants** | MCP tools, so assistants learn the bank's rules before coding and record that a person asked them to write it |

**Fixed rules decide, never AI.** Rovo and MCP only *explain* what VaultGate's deterministic rules decided. That's the right design for a regulated industry, and it's why every surface (the issue panel, the agent and the MCP tools) gives the same answer.

## How a release is checked

When someone moves a ticket to its approval status, the **VaultGate: independent approver** workflow validator runs:

1. **Collects evidence**: the ticket and its history, linked tickets and the parent epic up to 2 steps back, linked Confluence specs and every version's author, signed code evidence (pull-request authors, commit authors, reviewers), and anyone who asked an AI to write code for it.
2. **Decides with fixed rules**: AI agents and bots are refused → emergency override → freeze window → **the approver worked on any part of the release** → **part of the release could not be read** → **code review not independent** → readiness checks → approver promise (high risk) → enough independent sign-offs for the risk level → **CAB member for normal changes**.
3. **Refuses** the transition with a short, plain reason, or **allows** it and writes a **receipt**. The receipt records who approved, the version of every doc and ticket, the approved code, the risk, and how it was reviewed. Each receipt is fingerprinted (SHA-256) and chained to the one before.
4. **Keeps watching**: if the ticket or a linked spec changes after approval, the approval stops counting, the ticket can be sent back for re-approval, and the change is shown as a diff.

---

## 🤖 1. Best Agents: Rovo agent, skills and actions

> *Prize scope: Forge apps including the `rovo:agent` module, the `rovo:agentConnector` module, or apps with reusable `rovo:skill` and `rovo:action` modules that other agents can invoke as tools.*

VaultGate ships **all three**: an agent, reusable skills, and reusable actions.

### The `rovo:agent` "VaultGate"
For approvers, release managers and auditors. Its conversation starters:
- *Is this release cleared to ship?*
- *Who wrote and who reviewed the code for this release?*
- *Prove every payments release this quarter had different authors and approvers*
- *Did any approval skip VaultGate?*

It can also answer: *Can I approve PAY-12? Who can?* · *Is it a standard change, or does it need the CAB?* · *How was it reviewed before approval?* · *What's blocking my releases?* · *Why was PAY-12 sent back?* · *What does VG-CODE-1 mean?* · *Is receipt #14 genuine?* · *Answer these audit requests…*

Instructions: [`vaultgate/resource/agent/prompt.txt`](vaultgate/resource/agent/prompt.txt)

### 2 reusable `rovo:skill` modules
Step-by-step procedures built only from VaultGate's own actions, so any agent that loads them follows the same steps:

| Skill | What it does | Tools it uses |
|---|---|---|
| [`release-approval-check`](vaultgate/skills/release-approval-check/SKILL.md) | Full approval check of one release: status → can I approve → code evidence → change lane → next step | `check-release`, `can-i-approve`, `get-code-evidence`, `get-change-lane`, `find-approvers`, `get-review-record` |
| [`audit-evidence-answering`](vaultgate/skills/audit-evidence-answering/SKILL.md) | Turns an auditor's request list into evidence: OK / EXCEPTION / GAP / INVALID, never guessing | `answer-audit-requests`, `audit-summary`, `search-receipts`, `pick-audit-sample`, `list-bypasses` |

### 22 reusable `action` modules
Every action is a plain tool with typed inputs, so **any Rovo agent on the site can call it**, not only VaultGate's own agent:

`check-release` · `can-i-approve` · `find-approvers` · `get-bank-rules` · `register-ai-change` · `register-commit` · `report-deployment` · `get-change-lane` · `get-code-evidence` · `get-review-record` · `my-releases` · `what-changed-after-approval` · `explain-control` · `verify-receipt` · `check-rule-file` · `audit-summary` · `search-receipts` · `pick-audit-sample` · `answer-audit-requests` · `list-bypasses` · `find-affected-releases` · `draft-rule-tasks`

### Why this agent is different
- **AI never decides.** The agent cannot approve, override or soften a result. It calls deterministic actions and explains their output, and every fact it states comes from a tool result.
- **Safe by design.** Write actions (`register-ai-change`, `draft-rule-tasks`, …) ask the user to confirm. `draft-rule-tasks` only saves *drafts* that a Jira admin approves. Admin-only tools check Jira admin rights.
- **Runs as the user.** Ticket data is read with the caller's own permissions, so the agent only shows what Jira lets that person see.
- **No paid AI.** No Forge LLMs and no outside AI: the decision is code, and Rovo does the explaining.

---

## 🔌 2. Best app with Atlassian MCP

> *Prize scope: Forge apps that expose tools via the Atlassian MCP server using the `rovo:mcp` module. These can also be combined with open-source `skill.md` files which users can add to their third-party agents.*

### The `rovo:mcp` server "VaultGate Release Guard": 15 tools

AI coding assistants (Claude Code, Cursor, Rovo Studio and any other MCP client) reach VaultGate through Atlassian's hosted MCP endpoint `https://mcp.atlassian.com/forge/<app id>`, after a site admin turns on external tools for the app.

| When | Tool | What the assistant does |
|---|---|---|
| **Before writing code** | `get-bank-rules` | Learns the bank's rules for the files it's about to change (for example "card-encryption code needs 2 independent sign-offs and a security review") |
| **After writing code** | `register-ai-change` | Records that *you* asked an AI to write it, so you count as an author and can't approve it. **This closes the "the AI wrote it, so I can approve it" loophole.** |
| **Before merge / deploy** | `check-release`, `can-i-approve` | Stops if VaultGate says NO |
| **In CI / CD** | `register-commit`, `report-deployment` | Pins the approved commit and flags it if different code went live |
| **Day to day** | `my-releases`, `what-changed-after-approval`, `find-approvers`, `get-change-lane`, `get-code-evidence`, `get-review-record` | "What's blocking my releases?" and "Why was PAY-12 sent back?" |
| **Trust and compliance** | `verify-receipt`, `explain-control`, `check-rule-file` | Checks a receipt's fingerprint, link, whole chain and Confluence anchor; explains controls; lets compliance check a draft rule file without applying it |

AI tools can **read** and **register AI-written code**. They can **never** approve, submit code evidence or change settings.

### Open-source `SKILL.md` for third-party agents

[`vaultgate/integrations/coding-assistants/vaultgate-guard/SKILL.md`](vaultgate/integrations/coding-assistants/vaultgate-guard/SKILL.md) is a drop-in skill for any agent that supports skill files. It teaches the assistant *when* to call each VaultGate tool while it writes code.

The other files in [`vaultgate/integrations/coding-assistants/`](vaultgate/integrations/coding-assistants/):
- [`README.md`](vaultgate/integrations/coding-assistants/README.md): how a Jira admin enables the tools and how each developer connects their assistant (about 2 minutes),
- [`assistant-rules-snippet.md`](vaultgate/integrations/coding-assistants/assistant-rules-snippet.md): a rules snippet for assistants that use a rules file instead of skills.

The two Rovo skills in [`vaultgate/skills/`](vaultgate/skills/) are also open-source `SKILL.md` files, so third-party agents can reuse them too.

---

## 🕸️ 3. Best Teamwork Graph integration

> *Prize scope: apps that connect data into the graph and/or consume data from the Teamwork Graph API.*

VaultGate does **both**.

### ✍️ Connects data INTO the graph: `graph:connector` "VaultGate Release Status"
- Each release's VaultGate status (**Cleared**, **Changed after approval**, **Shipped**, **Shipped code is not the approved code**, **Temporary (emergency override)**…) is published to Teamwork Graph as it changes.
- That lets **Rovo Search and Rovo Chat answer "is PAY-12 cleared?"** anywhere in Atlassian, without opening VaultGate.
- An admin turns it on once in Atlassian Administration → Connected apps. VaultGate then publishes every known status and keeps it in sync incrementally.
- Code: [`vaultgate/src/lib/atlassian/twg.js`](vaultgate/src/lib/atlassian/twg.js)

### 📖 Consumes data FROM the graph: the Teamwork Graph API
- VaultGate reads **Atlassian Teams** through registered (persisted) Cypher queries, using `customQuery` with named operations, as Atlassian requires.
- **Team check:** if an approver shares an Atlassian team with someone who worked on the release, the panel says so and **the receipt records it for auditors**. Approvals between close teammates are exactly what auditors probe.
- **Admin probe:** shows exactly what the graph returns on *your* site (who created and reviewed pull requests, team membership, commits linked to a ticket) before any of it is used.
- **Safety rule:** graph data is an *observation*. It can only make VaultGate stricter, and it never allows an approval or removes anyone.
- Code: [`vaultgate/src/lib/atlassian/graph.js`](vaultgate/src/lib/atlassian/graph.js)

---

## 🏪 4. Best Marketplace published app

> *Prize scope: apps that are published to the Marketplace or submitted for listing.*

> **Listing / review ticket:** _add the link here once submitted_

VaultGate is built to pass Marketplace review:

| Requirement | Status |
|---|---|
| Production deploy | ✅ Deployed to the production environment and installed on a test site |
| **Runs on Atlassian** | ✅ No egress, no remote back end, no web trigger, no outside AI. All data stays in Forge storage |
| Distribution | ⏳ Set to Sharing in the Developer Console (in progress) |
| Privacy policy | ✅ [`vaultgate/PRIVACY.md`](vaultgate/PRIVACY.md) |
| **Personal data reporting** | ✅ A weekly job asks Atlassian which stored accounts were closed and removes them everywhere, **while keeping the receipt chain verifiable** ([`privacy.js`](vaultgate/src/lib/record/privacy.js)) |
| Terms, support, listing text | ✅ [`marketplace/`](marketplace/): `TERMS.md`, `SUPPORT.md`, `LISTING.md` |
| Least-privilege scopes | ✅ Every scope is commented in [`manifest.yml`](vaultgate/manifest.yml) with the feature that needs it |
| Quality | ✅ 188 automated tests, `forge lint` clean, plus an in-product control self-test |

**Privacy without breaking the audit trail.** Receipts are fingerprinted, so simply deleting a closed account's ID would look like tampering. VaultGate first writes a "privacy removal" entry into the chain, then cleans the receipts. A cleaned receipt is accepted only if that entry vouches for it. An official removal stays visible and checkable, and a secret edit is still caught.

---

## All features

### Two-person rule
- **Deep involvement check**: creators, editors, assignees and owners of the ticket, linked tickets, the parent epic and linked Confluence pages, up to 2 steps back (configurable from 1 to 3).
- **AI loophole closed**: whoever asked an AI assistant to write code for a ticket counts as its author.
- **AI agents never approve**: bots and agents are refused, and their human owner counts as an author.
- **Contractor guard**: contractors can never approve, and contractor work on sensitive code needs a senior full-time lead.
- **Quorum by risk**: LOW / MEDIUM / HIGH / CRITICAL, scored from banking areas (payments, ledger, customer data), protected code paths and past incidents. Critical releases need security and compliance sign-offs.
- **Buddy rings and rubber stamps**: flags pairs who keep approving each other and approvals given in seconds.

### Approval integrity
- **Tamper-evident receipt chain** with race-safe numbering, verified on demand.
- **Confluence chain anchor**: the chain head is written weekly to a Confluence page whose history VaultGate cannot change, so even a fully rebuilt chain is detected.
- **Changed after approval**: ticket and spec edits after sign-off are detected, and the release can be sent back automatically.
- **Approved = shipped**: the deploy pipeline reports what went live, and a different commit is flagged.
- **Bypass detector**: a ticket that reaches an approval status without the VaultGate check is recorded permanently and flagged.
- **NOT CHECKED**: if part of a release can't be read, VaultGate doesn't treat it as clean. By default the approval is refused.

### Review room
The approver sees, in one place: what happens on approval, the spec changes since the last approved version, the ticket text, the pull requests and changed files, risk and readiness, and who was involved. VaultGate quietly records which sections were opened, for which version, for how long, and an optional note, and freezes that into the receipt. Patterns become observations for auditors, never penalties.

### Change Autopilot (CAB)
- Admins define **standard-change templates** (never above MEDIUM risk). VaultGate **verifies** each claim.
- **STANDARD** changes skip the CAB meeting, **NORMAL** changes need a CAB member, and **EMERGENCY** uses the override.
- Includes a CAB agenda builder (published to Confluence) and lead time per lane.

### Auditor Autopilot
- Paste an auditor's request list as CSV. Each request is answered from the chain: **OK**, **EXCEPTION** (with the failed control id), **NOT_CHECKED**, **GAP** or **INVALID**. Nothing is guessed.
- Publishes a Confluence response page with a JSON pack that can be verified offline.
- Also includes an audit scorecard, receipt search, re-runnable seeded samples and rule tags.

### Emergencies
- **Break-glass** needs a reason or an incident. The release is marked temporary and a review ticket is created with a deadline.
- The **independent reviewer** validator stops the person who used the override from closing its review.

### Rule packs and your own rules
- **ISO/IEC 27001:2022, PCI DSS v4.0, SOX ITGC, EU DORA**, plus a regional example (RBI), each in one click. Packs only ever tighten settings.
- **Your own rule pack:** a JSON file checked by fixed code. It can only make rules **stricter**, a second admin approves it, and it's recorded in the chain with its SHA-256 fingerprint.

### Administration
- A **Home** page with a setup checklist, headline numbers, alerts and one-click Jira searches (`vaultgateState = "DRIFT"`).
- **Guard the guard**: settings changes need a second Jira admin and are recorded in the chain.
- A freeze calendar, rule change radar, access cleanup, replay scan of past releases, incident trace-back, leadership risk board and weekly summary page.

## Hard locks (cannot be switched off)

| Lock | Meaning |
|---|---|
| **Fail-closed** | If VaultGate can't finish its check, the approval is refused. It never allows on error. |
| **AI and bots never approve** | Not even with an emergency override. |
| **No approval without a receipt** | Every approval writes a receipt, and an approval that skipped VaultGate is itself recorded and flagged. |

## Controls and frameworks

| Control | What it checks |
|---|---|
| `VG-SOD-1` | Independent approver |
| `VG-SOD-2` | Contractors cannot approve |
| `VG-CODE-1` | Independent code review |
| `VG-CODE-2` | Verified (signed) code evidence |
| `VG-EV-1` | Complete evidence |
| `VG-READY-1` | Change readiness |
| `VG-QUORUM-1` | Enough sign-offs for the risk |
| `VG-CAB-1` | CAB approval for normal changes |
| `VG-FREEZE-1` | Change freeze |
| `VG-AI-1` | AI agents never approve, and AI requesters count as authors |
| `VG-DRIFT-1` | No change after approval |
| `VG-LOG-1` | Tamper-evident approval record |
| `VG-LOG-2` | No approval outside the control |
| `VG-EMERG-1` | Emergency changes reviewed |
| `VG-REVIEW-1` | Review evidence |

Each control lists related references (ISO/IEC 27001:2022 A.5.3 and A.8.32, PCI DSS v4.0 6.2.3.1, 6.5.1 and 10.3.2, DORA Art. 9, SOX ITGC, ITIL 4). **These are guidance for locating evidence, not legal advice.**

---

## ⚡ Try it in 5 minutes

Use two accounts: **A** creates the work, and **B** is independent.

1. **A** creates a ticket, links a Confluence spec and edits the spec.
2. **A** opens the ticket. The VaultGate panel says **NO**, gives the reason and suggests independent approvers.
3. **B** opens the **Review room**, then moves the ticket to approved. It goes through and a receipt is written.
4. **A** edits the spec again. The release is marked **changed after approval** and sent back.
5. Admin → **Approvals → Control self-test → Run**: all 17 scenarios pass (16 attacks blocked, 1 control case allowed).
6. Admin → **Audit → Auditor Autopilot → Use sample → Check requests**.
7. **Rovo chat → VaultGate agent:** *"Can PAY-1 be approved? Walk me through everything."* *(Best Agents)*
8. **From an AI coding assistant over MCP:** *"What are the bank's rules for src/payments/crypto/keys.ts?"* *(Best MCP)*
9. **Rovo Search:** look up the ticket's VaultGate status. *(Teamwork Graph)*

The full manual test plan is in [`MANUAL_TEST_CHECKLIST.md`](MANUAL_TEST_CHECKLIST.md).

## Install and set up

### Requirements
- Jira Cloud (Confluence optional but recommended) and Jira admin rights.
- To build it yourself: Node.js 22.23+ or 24.22+ and Forge CLI 16 (`npm install -g @forge/cli`).

### Build and deploy
```bash
cd vaultgate
npm install
npm test                       # 188 automated tests
forge deploy -e production
forge install -e production    # choose Jira, then run again for Confluence
```

### First-time setup (about 5 minutes)
Open **Jira settings → Apps → VaultGate**. The **Home** page lists every step and shows which are done.

1. **Add the approval check to your workflow** (required). Workflows → the approval transition → Rules → add **"VaultGate: independent approver"** → publish.
2. **Choose a Confluence space** for audit pages (Settings → Audit & reports).
3. *(Optional)* **Emergency reviews**: add **"VaultGate: independent reviewer"** to the transition into Done.
4. *(Optional)* **Change Autopilot**: add standard-change templates and CAB members.
5. *(Optional)* **Code evidence**: generate the signing secret and add the CI step (see below).
6. *(Optional)* **Teamwork Graph**: Atlassian Administration → Connected apps → VaultGate → Connect.
7. *(Optional)* **MCP for coding assistants**: Connected apps → VaultGate → turn on external tools ([guide](vaultgate/integrations/coding-assistants/README.md)).

Settings changes need a second Jira admin by default. For a single-admin trial, switch that off first.

## Signed code evidence from CI

Jira doesn't let apps read the pull requests in its Development panel, and many banks host code on their own servers. So the bank's CI **writes signed pull-request facts into the Jira ticket** (issue property `vaultgate-code`), and nothing calls into VaultGate from outside.

```bash
VAULTGATE_SECRET=... JIRA_SITE=https://<site>.atlassian.net \
JIRA_USER=<ci account> JIRA_TOKEN=<api token> \
node vaultgate/tools/send-attestation.mjs attestation.json
```

VaultGate verifies the HMAC-SHA256 signature on every check, and forged, edited or copied evidence blocks approval.

## Architecture

```
Jira workflow transition ──► validator.js ─┐
Issue / page events ───────► events.js ────┤
Issue panel / admin (UI Kit) ► resolvers.js ┼──► lib/rules/gate.js  (assess + decide, pure rules)
Rovo agent / skills / MCP ──► actions.js ───┤        │
Scheduled jobs ────────────► scheduled.js ─┘        ├─ rules/      evidence, two-person rule, policy, config, locks, controls
                                                     ├─ change/     code evidence, Review room, CAB, emergencies
                                                     ├─ record/     receipt chain, anchor, audit, self-test, privacy
                                                     ├─ reports/    Home, insights, risk board, replay, trace
                                                     └─ atlassian/  Jira, Confluence, Teamwork Graph APIs
```

- **Runtime:** Forge, Node.js 24, arm64. **UI:** Forge UI Kit.
- **Storage:** Forge Key-Value Storage. The signing secret uses encrypted secret storage.
- **Forge modules:** `jira:issuePanel`, `jira:adminPage`, 2 × `jira:workflowValidator`, `jira:entityProperty`, event `trigger`s, 4 × `scheduledTrigger`, **`rovo:agent`**, **2 × `rovo:skill`**, **`rovo:mcp`**, **22 × `action`**, **`graph:connector`**.
- **Permissions:** Jira (`read:jira-work`, `write:jira-work`, `read:jira-user`, `manage:jira-project`), Confluence (`read:page:confluence`, `read:confluence-content.summary`, `read:space:confluence`, `write:page:confluence`, `write:confluence-file`), Teamwork Graph (`read:object:jira`, `write:object:jira`, `delete:object:jira` and read-only `read:graph:*` scopes), `storage:app` and `report:personal-data`.

## Security and privacy

- **Runs on Atlassian**: no external egress, no remote back end, no web trigger, no outside AI.
- Data in the panel and the agent / MCP tools is read **as the user**, so people only see what Jira lets them see.
- Fail-closed on errors. Settings changes need two admins and are recorded in the chain.
- **Personal data reporting**: closed Atlassian accounts are removed every week, and the chain stays verifiable.
- The audit pack can be verified offline: `node vaultgate/tools/verify-audit-pack.mjs <file>`.
- Privacy policy: [`vaultgate/PRIVACY.md`](vaultgate/PRIVACY.md)

## Testing

```bash
cd vaultgate && npm test
```

**188 automated tests** run the real handlers (validator, events, resolvers, actions) against in-memory fakes of Jira, Confluence and Forge storage. They cover every rule, the hard locks, the bypass detector, signed code evidence (forged, copied, replayed), the chain (tampering, deletion, a rebuilt chain against the Confluence anchor, race-safe numbering), closed-account removal, Auditor Autopilot, the Review room, Change Autopilot and every self-test scenario.

The in-product **Control self-test** runs the same rules on the installed site, so a bank can check its own install at any time.

## Limits and honest notes

- VaultGate can't edit workflows itself, so an admin adds the validator once.
- Code evidence needs a CI step. Reading Bitbucket Cloud directly isn't built yet.
- Rovo skills and Rovo MCP are Atlassian Preview features.
- Framework references are guidance, not legal advice.
- Networks whose DNS blocks `*.atlassian-dev.net` will see Forge apps stuck loading. That's a network issue, not an app issue.

## Repository layout

```
README.md                    this file
MANUAL_TEST_CHECKLIST.md     manual test plan for a real Jira site
marketplace/                 listing text, terms, support, release checklist
vaultgate/
  manifest.yml               Forge app definition
  PRIVACY.md                 privacy policy
  src/
    validator.js             approval gate (workflow validator)
    reviewValidator.js       independent reviewer for emergency reviews
    events.js                receipts, drift, bypass detector
    resolvers.js             issue panel and admin page back end
    actions.js               Rovo agent actions and MCP tools
    scheduled.js             daily, hourly and weekly jobs
    frontend/                issue panel and admin page (UI Kit)
    lib/rules/               the decision: evidence, two-person rule, policy, hard locks, controls
    lib/change/              code evidence, Review room, Change Autopilot, emergencies
    lib/record/              receipt chain, anchor, audit, self-test, governance, privacy
    lib/reports/             Home, insights, risk board, replay, incident trace-back
    lib/atlassian/           Jira, Confluence and Teamwork Graph helpers
  skills/                    Rovo skills (SKILL.md)
  resource/agent/            Rovo agent instructions
  integrations/              open-source SKILL.md and setup for AI coding assistants (MCP)
  tools/                     send-attestation.mjs (CI), verify-audit-pack.mjs (auditors)
  test/                      188 automated tests
```

---

<div align="center">

**VaultGate**: because "trust me" is not an audit trail.

</div>
