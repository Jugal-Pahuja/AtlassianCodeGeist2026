# 🧰 More features, explained

[← Back to README](../README.md) · [All features at a glance](features.md)

The README covers VaultGate's headline features. This page explains the rest: what each one does, why a bank needs it, and where to find it. Everything here is decided by fixed rules in VaultGate's own code. No AI makes these decisions.

**Contents**

| Approvals and rules | Detection and insights | Audit and evidence |
|---|---|---|
| [Freeze calendar](#-freeze-calendar) | [Buddy rings and rubber stamps](#-buddy-rings-and-rubber-stamps) | [Audit Room](#-audit-room) |
| [Watch-only mode](#-watch-only-mode) | [Replay scan](#-replay-scan-what-would-we-have-caught) | [Auditor sample](#-auditor-sample) |
| [Guard the guard](#-guard-the-guard) | [Incident trace-back](#-incident-trace-back) | [Rule change radar](#-rule-change-radar) |
| [Approver promise](#-approver-promise) | [Leadership risk board](#-leadership-risk-board) | [Searchable in Jira (JQL)](#-searchable-in-jira-jql) |
| [Fast Lane](#-fast-lane) | [Weekly risk summary](#-weekly-risk-summary) | [Signed code evidence from CI](#-signed-code-evidence-from-ci) |
| [Independent approver finder](#-independent-approver-finder) | [Access cleanup](#-access-cleanup) | |
| [NOT CHECKED, never "clean"](#-not-checked-never-clean) | | |
| [Changed after approval](#-changed-after-approval) | | |
| [Approved = shipped](#-approved--shipped) | | |

---

## Approvals and rules

### 🧊 Freeze calendar
Banks stop releases at risky times: quarter-end, audits, festive sales, salary days.
- **Freeze windows** are date ranges (for example "Year-end close, 24 Dec – 2 Jan"), and **monthly freeze days** repeat every month (for example "Salary day: 1st and 30th").
- During a freeze, approvals are refused with the freeze's name, and the approvers who tried are **queued**.
- An **hourly check** notices when the freeze ends and comments on each queued ticket, mentioning the people who can now approve.
- Real emergencies still use [break-glass](features.md#-emergencies), which is recorded and reviewed.

*Where:* Admin → Settings → Change control. *Queue:* Admin → Audit → Audit Room → Freeze queue.

### 👀 Watch-only mode
Try VaultGate on live projects with **zero risk**. Every check runs as normal, but nothing is blocked: an approval that *would* have been stopped goes through, and its receipt records **"would have been blocked"** with the reason. The issue panel shows the same warning. Once the team trusts the results, switch watch-only off.

*Where:* Admin → Settings → Advanced.

### 🛡️ Guard the guard
An admin could quietly switch the rules off before approving their own change. So:
- **Every settings change is a proposal** that a **different Jira admin** must approve. The proposer can never approve their own proposal.
- The approved change is written into the **receipt chain** (a `CONFIG_CHANGE` record), showing who proposed it, who approved it and exactly what changed.
- Rule packs and your own rule file go through the same two-admin path.
- [Hard locks](../README.md#-hard-locks) (fail-closed, AI never approves, no approval without a receipt) can't be switched off at all.

### ✍️ Approver promise
For **HIGH** and **CRITICAL** releases, the approver must tick a short promise in the issue panel before approving:
1. *I reviewed the change itself (code, spec or settings), not only the ticket.*
2. *I checked the rollback plan and it would undo this change.*
3. *I did not work on this change and have no conflict of interest with those who did.*

The signed promise is frozen into the receipt. If the ticket changes afterwards, the promise no longer counts and must be signed again.

### ⚡ Fast Lane
When someone edits a release and its readiness check is **fully green** (and it isn't CRITICAL or already approved), VaultGate finds the best independent approver and **pings them once** with a comment and a short handover note. Ready work doesn't sit waiting for someone to notice it.

### 🧭 Independent approver finder
"Who *can* approve this?" VaultGate lists only people who are **not involved anywhere** in the release (and aren't contractors), then ranks them by:
- **Knows the project:** work they did in it in the last 90 days.
- **Has time:** fewer open tickets assigned to them.
- **Not a buddy:** pushed down if they often approve this person's work.

It writes a **handover note** (summary, risk, sign-offs needed, readiness) and the requester can **ask them in one click**. The same finder powers the Rovo action and MCP tool `find-approvers`.

### ❔ NOT CHECKED, never "clean"
If VaultGate can't read part of a release (a restricted linked ticket or spec, an API error), that part is marked **NOT CHECKED**. It's never silently treated as clean:
- By default the approval is **refused**, with what couldn't be read and why.
- A bank can switch this to a warning instead. Then the receipt records what wasn't checked, and Auditor Autopilot answers **NOT_CHECKED** for it, never OK.

### 🔁 Changed after approval
An approval covers an exact version of the work. If the **ticket's summary or description**, or a **linked Confluence spec**, changes after sign-off:
- The release is marked **changed after approval** (`DRIFT`), with who changed what and when.
- By default the ticket is **sent back** to the status it was in before approval, so it needs a fresh independent approval.
- The issue panel shows **exactly what changed** (a before/after diff for specs).
- A daily sweep double-checks in case an event was missed. Approvals not shipped within **14 days** expire.

### 🚢 Approved = shipped
An approval should cover the code that actually goes live.
- The **approved commit** is frozen into the receipt (sent by CI through `register-commit`, or written as `Commit: <sha>` in the ticket).
- After deploying, the pipeline reports the **deployed commit** through `report-deployment`.
- Same commit → the release is marked **SHIPPED**. A different commit → it's flagged **"shipped code isn't the approved code"**, with a comment on the ticket.

---

## Detection and insights

### 👯 Buddy rings and rubber stamps
- **Buddy rings:** two people who keep approving each other's work (by default 2+ times in 90 days) are flagged. They're also ranked lower as approvers for each other. *See them in:* Admin → Approvals → Patterns.
- **Rubber stamps:** approvals given within seconds (by default under 60) of the ticket reaching its approval status are flagged as "approved without looking".

These are **flags for humans**, not blocks. They appear on the admin page and in the receipts.

### ⏪ Replay scan ("what would we have caught?")
Before switching VaultGate on, run it over the **last 90 days** of finished releases. For each one, it shows whether the person who moved it to Done was involved in the work (**self-approved**), and whether it was a **rubber stamp**. The headline reads, for example, *"If VaultGate had been on, 7 of 52 releases would have been blocked."* It only reads; nothing is changed. It runs in small steps, so even large projects finish.

*Where:* Admin → Change control → Replay scan.

### 🔥 Incident trace-back
When someone opens an **outage ticket** (an issue type like "Incident" or "Outage", or a ticket in your incident project, for example in Jira Service Management), the VaultGate panel switches to **trace-back**. It lists recent VaultGate-approved releases that touched the **same system**, matched by banking area, components, labels and shared words. Each one shows who wrote it, who approved it, the risk, warnings and anything changed after approval. **One click attaches the list to the incident** as a comment.

Incident history also **raises the risk level** of new releases in the same area.

### 🌡️ Leadership risk board
A heat map for the CISO and leadership: for each **team (Jira project)** and each **banking system** (payments, ledger, customer data…), it shows releases, approvals blocked, emergency overrides, changes after approval, and "shipped ≠ approved" events, rated GREEN / YELLOW / ORANGE / RED. You can view the last 7, 30 or 90 days.

*Where:* Admin → Approvals → Risk board.

### 📰 Weekly risk summary
Every Monday, VaultGate writes a short **plain-English summary** of last week from the receipt chain, for example *"12 releases, 2 blocked, 1 emergency override (reviewed)…"*, with the team table. It's built by fixed rules (no AI) and written to the Audit Room Confluence space. The Rovo agent can discuss it.

### 🧹 Access cleanup
Approval rights in Jira come from project roles, and people keep those roles long after they change teams or leave. The scan lists, per project, everyone in a role who:
- has a **deactivated account** (left the company), or
- has done **no work in that project for 60+ days** (configurable).

A Jira admin removes the role in one click. The removal runs **as that admin**, so Jira itself checks they're allowed to.

*Where:* Admin → Settings → People & access.

---

## Audit and evidence

### 🏛️ Audit Room
The auditor's dashboard:
- An **audit scorecard** for any quarter (for example `2026-Q4`) or all time: releases approved, **% checked by an independent person**, emergency overrides and how many were reviewed, very fast approvals, approvals that skipped VaultGate, settings changes, and whether the receipt chain is intact. Each line is OK or CHECK.
- **Publish to Confluence:** a scorecard page in your Audit Room space, with the **audit pack** (every receipt, as JSON) attached.
- Auditors verify the pack **offline** with `verify-audit-pack.mjs`, with no Atlassian access. It recomputes every fingerprint and chain link.
- Also lists emergency overrides with their review status, and the freeze queue.

*Where:* Admin → Audit → Audit Room.

### 🎯 Auditor sample
Auditors usually test a **sample** of changes, for example 25. VaultGate picks a **fair, repeatable random sample**: the auditor chooses a seed, and the same seed always gives the same sample, so they can re-check it themselves. You can filter by quarter and rule tag (for example `PCI-DSS 6.4.2`). The **proof pack** contains each sampled receipt plus the one before it, so every chain link can be checked on its own. It can also be published to Confluence.

*Where:* Admin → Audit → Auditor sample. Rovo action: `pick-audit-sample`.

### 📡 Rule change radar
Banks' rules change: new regulator circulars, new internal policies.
1. List the Confluence **rule pages** to watch in Settings. When one is edited, an **alert** appears on the admin page.
2. Ask the VaultGate **Rovo agent** to break the new rule into to-dos. It finds **affected releases in progress** (`find-affected-releases`) and saves **draft Jira tasks** (`draft-rule-tasks`).
3. **Nothing is created in Jira until an admin approves the draft.** A human stays in charge.

*Where:* Admin → Change control → Rule change radar.

### 🔎 Searchable in Jira (JQL)
VaultGate writes each release's status to a Jira issue property, so you can search, filter and build dashboards with plain JQL:

```
vaultgateState = "DRIFT"        # changed after approval
vaultgateState = "CLEARED"      # approved, ready to ship
vaultgateState = "EXPIRED"      # approval too old, never shipped
vaultgateReceipt > 100          # by receipt number
```

The admin Home page has one-click versions of these searches.

### 🔏 Signed code evidence from CI
Jira doesn't let apps read the pull requests in its Development panel, and many banks host code on their own servers. So **CI writes signed facts** about each pull request (author, reviewers, merge commit, files) into the Jira ticket.
- Each fact is signed with **HMAC-SHA256** using a secret only the bank's CI and VaultGate know. The secret is shown once, and rotating it invalidates old evidence.
- VaultGate checks the signature every time. **Forged, edited, or copied-from-another-ticket evidence blocks approval.**
- A **code identity map** links logins and emails (for example `github:priya-dev`) to Jira users, so PR authors and reviewers count as involved people.
- It flags **self-reviewed** and **unreviewed** pull requests. By default, HIGH and CRITICAL releases and protected code paths **require** code evidence.
- Works with GitHub, GitLab, Bitbucket, Azure DevOps or plain git.

*Setup:* [Signed code evidence from CI](setup.md#signed-code-evidence-from-ci).

---

[← Back to README](../README.md)
