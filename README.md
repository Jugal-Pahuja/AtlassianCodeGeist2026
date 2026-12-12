# VaultGate

**Nobody approves their own work, and everyone can prove it.**

VaultGate is an Atlassian Forge app for banks, fintechs and other regulated teams. It enforces the
two-person rule (segregation of duties) on every release in Jira, across the **spec in Confluence, the
ticket, the code and the approval**, and keeps a tamper-evident record that auditors can verify
themselves.

- **Built on:** Jira, Jira Service Management workflows, Confluence, Rovo (agent, skills, MCP)
- **Runs on Atlassian:** all data stays in your Atlassian cloud. No outside servers, no outside AI.
- **Decisions:** made by fixed, explainable rules, never by AI. AI only explains the result.
- **Codegeist 2026 track:** Apps for Specialized Industries (finance)

---

## Contents

1. [The problem](#1-the-problem)
2. [What VaultGate does](#2-what-vaultgate-does)
3. [How a release is checked](#3-how-a-release-is-checked)
4. [Features](#4-features)
5. [Hard locks](#5-hard-locks-cannot-be-switched-off)
6. [Controls and frameworks](#6-controls-and-frameworks)
7. [Install and set up](#7-install-and-set-up)
8. [Try it](#8-try-it)
9. [Rovo agent, skills and MCP](#9-rovo-agent-skills-and-mcp)
10. [Signed code evidence from CI](#10-signed-code-evidence-from-ci)
11. [Architecture](#11-architecture)
12. [Security and privacy](#12-security-and-privacy)
13. [Testing](#13-testing)
14. [Limits and honest notes](#14-limits-and-honest-notes)
15. [Repository layout](#15-repository-layout)

---

## 1. The problem

In banking, the person who makes a change must never be the person who approves it. Regulators require
it and auditors test it every year.

Jira's built-in approvals check **who is listed** on a ticket (reporter, assignee, an approver group).
They do not check **who actually touched the work**:

- the engineer who quietly edited the linked Confluence spec,
- the author of the parent epic,
- the developer whose pull request was "reviewed" by themselves,
- the person who asked an AI assistant to write the code.

Banks also lose weeks every audit collecting screenshots to prove approvals were independent, and a
"six-eyes" approval can still pass a mistake when nobody actually looks at what they approve. In 2020 a
bank wired about $900 million instead of a $7.8 million interest payment after such an approval.

## 2. What VaultGate does

| For | VaultGate gives them |
|---|---|
| **Approvers** | A clear YES/NO on every ticket with the exact reason, and a **Review room** showing exactly what they are approving. |
| **Engineers** | Readiness checks before asking for approval, and the best independent approvers to ask. |
| **Change managers** | **Change Autopilot**: verified standard changes skip the weekly CAB meeting; normal changes need a CAB member. |
| **Security / risk** | Hard locks, a **bypass detector**, a live **control self-test**, emergency overrides that are always reviewed. |
| **Auditors** | **Auditor Autopilot** answers a whole evidence-request list from the receipt chain, with an offline-verifiable pack. |
| **AI coding assistants** | MCP tools so assistants learn the bank's rules before coding and record "a person asked me to write this". |

## 3. How a release is checked

When someone tries to move a ticket to its approval status, the **VaultGate: independent approver**
workflow validator runs:

1. **Collects evidence**: the ticket and its history, linked tickets and the parent epic up to 2 steps
   back, linked Confluence specs and every version author, signed code evidence (pull-request authors,
   commit authors, reviewers), and anyone who asked an AI to write code for it.
2. **Decides with fixed rules**, in this order:
   AI agents and bots are refused → emergency override → freeze window → **the approver worked on any part
   of the release** → **part of the release could not be read** → **code review not independent / code
   evidence missing** → readiness checks → approver promise (high risk) → enough independent sign-offs
   for the risk level → **CAB member for normal changes**.
3. **Refuses** the transition with a short, plain reason, or **allows** it and writes a **receipt**:
   who approved, what version of every doc and ticket, the code that was approved, the risk, how it was
   reviewed. Each receipt is fingerprinted (SHA-256) and chained to the one before.
4. **Keeps watching**: if the ticket or a linked spec changes after approval, the approval stops
   counting, the ticket can be sent back for re-approval, and the change is shown as a diff.

The same decision is shown in the issue panel, to the Rovo agent and to MCP tools, so every surface
gives the same answer.

## 4. Features

### Two-person rule
- **Deep involvement check**: creators, editors, assignees and owners of the ticket, linked tickets,
  the parent epic and linked Confluence pages, up to 2 steps back (configurable 1–3).
- **AI loophole closed**: whoever asked an AI assistant to write code for a ticket counts as its author.
- **AI agents never approve**: bots and agents are refused; their human owner counts as an author.
- **Contractor guard**: contractors can never approve; contractor work on sensitive code needs a senior
  full-time lead.
- **Quorum by risk**: LOW / MEDIUM / HIGH / CRITICAL, scored from banking areas (payments, ledger,
  customer data), protected code paths and past incidents; critical releases need security and
  compliance sign-offs.
- **Buddy rings and rubber stamps**: pairs who keep approving each other, and approvals given in seconds.

### Approval integrity
- **Tamper-evident receipt chain** with race-safe numbering, verified on demand.
- **Confluence chain anchor**: the chain head is written weekly to a Confluence page whose history
  VaultGate cannot change, so even a fully rebuilt chain is detected.
- **Changed after approval**: ticket and spec edits after sign-off are detected; the release can be sent
  back for re-approval automatically.
- **Approved = shipped**: the deploy pipeline reports what went live; a different commit is flagged.
- **Bypass detector**: a ticket that reaches an approval status without the VaultGate check is recorded
  permanently and flagged.
- **NOT CHECKED**: if part of a release can't be read (a restricted spec, an API error), VaultGate does
  not treat it as clean; by default the approval is refused.

### Review room
The approver sees, in one place: what happens on approval, the spec changes since the last approved
version, the ticket text, the pull requests and changed files, risk and readiness, and who was involved.
They review as they see fit. VaultGate quietly records which sections were opened, for which version, how
long, and an optional note, and freezes that into the receipt. Patterns (not opened, older version,
very quick) become observations for auditors, never penalties. An optional bank policy can require the
Review room before approving.

### Change Autopilot (CAB)
- Admins define **standard-change templates** (never above MEDIUM risk). A ticket claims one with a
  `std-<id>` label; VaultGate **verifies** the claim (risk, every readiness check, no contractor).
- **STANDARD** changes need an independent approver but no CAB meeting. **NORMAL** changes need a CAB
  member. **EMERGENCY** uses the override.
- CAB agenda builder (publishes to Confluence) and lead time per lane.

### Auditor Autopilot
- Paste an auditor's request list as CSV (`id, keyword, period, tag, project`).
- Each request is answered from the receipt chain: **OK**, **EXCEPTION** (with the failed control id),
  **NOT_CHECKED**, **GAP** (no evidence; never shown as OK) or **INVALID** (bad row; never guessed).
- Publishes a Confluence response page with a JSON pack containing the whole chain, verifiable offline.
- Also: audit scorecard, receipt search, seeded random samples an auditor can re-run, rule tags.

### Emergencies
- **Break-glass**: a typed reason or an incident is required; the release is marked temporary, a review
  ticket is created with a deadline, everything is recorded.
- **Independent reviewer** validator: the person who used or approved the override cannot close its review.

### Readiness
Linked ticket or spec, rollback plan, testing evidence, security review for high risk, no open blocking
tickets, no unticked items in the linked spec's checklist. Required items can block approval; the rest are
suggestions.

### Rule packs and your own rules
- **International standards** in one click: ISO/IEC 27001:2022, PCI DSS v4.0, SOX ITGC, EU DORA, plus one
  regional example (RBI) to show how a bank adds its own regulator. **View rules** shows exactly what each
  pack turns on; packs only ever tighten settings.
- **Your own rule pack:** write your bank's rules in VaultGate's JSON template and paste it in. Fixed code
  checks every line (no AI): rules can only be made **stricter**, unknown fields and any weakening reject the
  whole file, people are never taken from a file, hard locks never change. You see a preview of every change,
  a second admin approves it, and it is recorded in the receipt chain with the file's SHA-256 fingerprint.

### Teamwork Graph
- **Writes** each release's VaultGate status to Teamwork Graph, so it is visible in Rovo search.
- **Reads** Atlassian Teams through registered (persisted) Cypher queries: if an approver shares an Atlassian
  team with someone who worked on the release, the panel says so and the receipt records it for auditors.
  This is an observation only; it never blocks or allows an approval.
- An admin **probe** shows exactly what the graph returns on the site, and where the query keys are saved.

### Administration
- **Home**: status, headline numbers, an automatic **setup checklist** with "Show me how" / "Fix",
  recent activity, alerts, one-click Jira searches by VaultGate status.
- **Settings** as cards with visible switch names; lists edited as rows with clear errors.
- **Guard the guard**: settings changes need a second Jira admin and are recorded in the chain.
- Freeze calendar, rule packs, rule change radar, access cleanup, replay scan of past releases,
  incident trace-back, leadership risk board and weekly summary page.

## 5. Hard locks (cannot be switched off)

| Lock | Meaning |
|---|---|
| **Fail-closed** | If VaultGate cannot finish its check, the approval is refused. Never "allow on error". |
| **AI and bots never approve** | Not even with an emergency override. |
| **No approval without a receipt** | Every approval writes a receipt; an approval that skipped VaultGate is itself recorded and flagged. |

These are enforced in code on every read of the settings; no setting, admin or pair of admins can change
them.

## 6. Controls and frameworks

Every check has a control id, shown on blocks, in audit answers and in the self-test.

| Control | What it checks |
|---|---|
| `VG-SOD-1` | Independent approver (nobody who touched any part of the release) |
| `VG-SOD-2` | Contractors cannot approve |
| `VG-CODE-1` | Independent code review (author ≠ reviewer, never unreviewed) |
| `VG-CODE-2` | Verified code evidence (signed, not forged or copied) |
| `VG-EV-1` | Complete evidence (unreadable parts are not treated as clean) |
| `VG-READY-1` | Change readiness |
| `VG-QUORUM-1` | Enough independent sign-offs for the risk |
| `VG-CAB-1` | CAB approval for normal changes |
| `VG-FREEZE-1` | Change freeze |
| `VG-AI-1` | AI agents never approve; AI requesters count as authors |
| `VG-DRIFT-1` | No change after approval |
| `VG-LOG-1` | Tamper-evident approval record |
| `VG-LOG-2` | No approval outside the control |
| `VG-EMERG-1` | Emergency changes reviewed |
| `VG-REVIEW-1` | Review evidence |

Each control lists related international framework references (for example ISO/IEC 27001:2022 A.5.3 and
A.8.32, PCI DSS v4.0 Req. 6.2.3.1, 6.5.1 and 10.3.2, DORA Art. 9, SOX ITGC program change management,
ITIL 4 change enablement). **These references are guidance to help locate evidence, not legal advice.**
Each bank maps them to its own control library.

## 7. Install and set up

### Requirements
- Jira Cloud (Confluence optional but recommended), Jira admin rights.
- To build it yourself: Node.js 22.23+ or 24.22+ and the Forge CLI 16 (`npm install -g @forge/cli`).

### Build and deploy (developers)
```bash
cd vaultgate
npm install
npm test                 # 179 automated tests
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

### First-time setup (about 5 minutes)
Open **Jira settings → Apps → VaultGate**. The **Home** page lists every step and shows which are done.

1. **Add the approval check to your workflow** (required). Jira settings → Work items → Workflows → edit
   the release workflow → select the approval transition → Rules → add **"VaultGate: independent
   approver"** → publish. Move any ticket through it once; the Home step turns green.
2. **Choose a Confluence space** for audit pages (Settings → Audit & reports).
3. *(Optional)* **Emergency review tickets**: add **"VaultGate: independent reviewer"** to the transition
   into Done.
4. *(Optional)* **Change Autopilot**: turn it on, add standard-change templates and CAB members.
5. *(Optional)* **Code evidence**: generate the signing secret and add the CI step
   ([section 10](#10-signed-code-evidence-from-ci)).
6. *(Optional)* **Teamwork Graph**: Atlassian Administration → Apps → Connected apps → VaultGate →
   Connections → Connect.

Settings changes need a second Jira admin by default (Guard the guard). For a single-admin trial, switch
that off first.

## 8. Try it

Use two accounts: **A** creates the work, **B** is independent.

1. **A** creates a ticket, links a Confluence spec and edits the spec.
2. **A** opens the ticket: the VaultGate panel says **NO** with the reason and suggests independent
   approvers.
3. **B** edits nothing, opens the **Review room**, then moves the ticket to approved: it goes through and
   a receipt is written.
4. **A** edits the spec again: the release is marked **changed after approval** and sent back.
5. Admin → **Approvals → Control self-test → Run**: 17 of 17 scenarios pass (16 attacks blocked, 1 control
   case allowed).
6. Admin → **Audit → Auditor Autopilot → Use sample → Check requests**.
7. Rovo chat → **VaultGate** agent: *"Can PAY-1 be approved? Walk me through everything."*

A full manual test plan is in [`MANUAL_TEST_CHECKLIST.md`](MANUAL_TEST_CHECKLIST.md).

## 9. Rovo agent, skills and MCP

**Rovo agent "VaultGate"** answers from VaultGate's rules (21 tools), for example:
- *Is PAY-12 cleared to ship? Can I approve it? Who can?*
- *Who wrote and who reviewed the code for PAY-12? Is the review independent?*
- *Is PAY-12 a standard change? Does it need the CAB?*
- *How was PAY-12 reviewed before approval?*
- *What's blocking my releases?* / *Why was PAY-12 sent back?*
- *What does VG-CODE-1 mean?* / *Is receipt #14 genuine?* / *(admins) Check this rule file*
- *Answer these audit requests…* / *Did any approval skip VaultGate?* (admins)

**Rovo skills**: `release-approval-check` (step-by-step approval check) and `audit-evidence-answering`.

**MCP server "VaultGate Release Guard"** exposes the same tools to external MCP clients through Atlassian's
remote MCP endpoint, `https://mcp.atlassian.com/forge/<app id>`, after a site admin enables external
tools for the app. An AI coding assistant can then:
- call `get-bank-rules` before editing protected code,
- call `register-ai-change` after writing code, so the requester cannot approve that release,
- call `check-release` before suggesting a merge or deploy,
- answer *"what's blocking my releases?"* (`my-releases`) and *"why was PAY-12 sent back?"*
  (`what-changed-after-approval`),
- explain a control and its framework references (`explain-control`),
- check that an approval receipt is genuine: fingerprint, link, whole chain, Confluence anchor (`verify-receipt`),
- help a compliance officer draft a rule file and check it without applying anything (`check-rule-file`, admins).

AI tools can read and register AI-written code; they can **never** approve, submit code evidence or
change settings. Setup steps for banks: [`vaultgate/integrations/coding-assistants`](vaultgate/integrations/coding-assistants).

Write actions ask the user to confirm. Every call runs with the calling user's own permissions.

## 10. Signed code evidence from CI

Jira does not let apps read the pull requests in its Development panel, and many banks host code on
their own servers. So the bank's CI **writes signed pull-request facts into the Jira ticket** (issue
property `vaultgate-code`). Nothing calls into VaultGate from outside.

1. Admin → **Settings → Code evidence → Generate secret** (shown once).
2. In CI, after a pull request is merged:
   ```bash
   VAULTGATE_SECRET=... JIRA_SITE=https://<site>.atlassian.net \
   JIRA_USER=<ci service account> JIRA_TOKEN=<api token> \
   node vaultgate/tools/send-attestation.mjs attestation.json
   ```
3. Map code identities (for example `github:priya-dev`) to Jira users in Settings.

VaultGate verifies the HMAC-SHA256 signature every time it checks the ticket. Forged, edited or copied
evidence blocks approval. By default, HIGH and CRITICAL releases and protected code paths require code
evidence once the secret is set up.

## 11. Architecture

```
Jira workflow transition ──► validator.js ─┐
Issue / page events ───────► events.js ────┤
Issue panel / admin (UI Kit) ► resolvers.js ┼──► lib/rules/gate.js  (assess + decide, pure rules)
Rovo agent / skills / MCP ──► actions.js ───┤        │
Scheduled jobs ────────────► scheduled.js ─┘        ├─ rules/      evidence, SoD, policy, config, locks, controls
                                                     ├─ change/     code evidence, Review room, CAB, emergencies
                                                     ├─ record/     receipt chain, anchor, audit, self-test
                                                     ├─ reports/    Home, insights, risk board, replay, trace
                                                     └─ atlassian/  Jira, Confluence, Teamwork Graph APIs
```

- **Runtime:** Forge, Node.js 24, arm64. **UI:** Forge UI Kit (`src/frontend`).
- **Storage:** Forge Key-Value Storage; the signing secret uses Forge's encrypted secret storage.
- **Status in Jira:** issue property `vaultgate` (searchable: `vaultgateState = "DRIFT"`).
- **Forge modules:** `jira:issuePanel`, `jira:adminPage`, 2 × `jira:workflowValidator`,
  `jira:entityProperty`, event `trigger`s, `scheduledTrigger`s, `rovo:agent`, `rovo:skill`, `rovo:mcp`,
  22 `action`s, `graph:connector`.
- **Permissions:** `read:jira-work`, `write:jira-work`, `read:jira-user`, `read:page:confluence`,
  `read:confluence-content.summary`, `read:space:confluence`, `write:page:confluence`,
  `write:confluence-file`, `read:object:jira`, `write:object:jira`, `delete:object:jira`,
  `manage:jira-project`, `storage:app`, and read-only Teamwork Graph scopes (`read:graph:user:atlassian`,
  `read:graph:team:atlassian`, `read:graph:issue:jira`, `read:graph:pull-request:external`,
  `read:graph:commit:external`) used only by the admin's Teamwork Graph probe.

## 12. Security and privacy

- **Runs on Atlassian**: no external egress, no remote back end, no web trigger, no outside AI.
- Issue data in the panel and in agent/MCP tools is read **as the user** first, so people only see what
  Jira lets them see. Admin-only tools check Jira admin rights.
- Fail-closed on errors; settings changes need two admins and are recorded in the chain.
- The audit pack can be verified offline with `node vaultgate/tools/verify-audit-pack.mjs <file>`.

## 13. Testing

```bash
cd vaultgate && npm test
```

179 automated tests run the real handlers (validator, events, resolvers, actions) against in-memory
fakes of Jira, Confluence and Forge storage. They cover every rule, the hard locks, the bypass detector,
signed code evidence (forged, copied, replayed, unmapped), the chain (tampering, deletion, rebuilt chain
vs. Confluence anchor, race-safe numbering), Auditor Autopilot statuses, the Review room, Change Autopilot
lanes and every self-test scenario.

The **Control self-test** in the admin page runs the same decision rules on the installed site, so a
bank can check its own install at any time.

## 14. Limits and honest notes

- VaultGate cannot edit workflows itself: an admin adds the validator once.
- Code evidence needs a CI step (or no code evidence is used). Reading Bitbucket Cloud directly is not
  built yet.
- Rovo skills and Rovo MCP are Atlassian Preview features.
- Framework references are guidance, not legal advice.
- Users on networks whose DNS blocks `*.atlassian-dev.net` will see Forge apps stuck loading; this is a
  network issue, not an app issue.

## 15. Repository layout

```
README.md                    this file
MANUAL_TEST_CHECKLIST.md     manual test plan for a real Jira site
marketplace/                 listing text, privacy policy, terms, support, release checklist
vaultgate/
  manifest.yml               Forge app definition
  src/
    index.js                 functions exported to Forge
    validator.js             approval gate (workflow validator)
    reviewValidator.js       independent reviewer for emergency reviews
    events.js                receipts, drift, bypass detector, fast lane
    resolvers.js             issue panel and admin page back end
    actions.js               Rovo agent and MCP tools
    scheduled.js             daily, hourly and weekly jobs
    frontend/                panel.jsx, admin.jsx, ui.jsx, settingsRows.js
    lib/
      rules/                 the decision: evidence, two-person rule, policy, settings, hard locks, controls
      change/                code evidence, Review room, Change Autopilot / CAB, emergencies, approvers
      record/                receipt chain, Confluence anchor, audit answers, self-test, governance
      reports/               admin Home, insights, risk board, replay, incident trace-back
      atlassian/             Jira, Confluence and Teamwork Graph API helpers
  skills/                    Rovo skills (SKILL.md)
  resource/agent/prompt.txt  Rovo agent instructions
  tools/                     send-attestation.mjs (CI), verify-audit-pack.mjs (auditors)
  integrations/              guide for connecting AI coding assistants over MCP
  test/                      automated tests
```
