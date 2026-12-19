# ✨ All features

[← Back to README](../README.md)

- [Two-person rule](#-two-person-rule)
- [Approval integrity](#-approval-integrity)
- [Review room](#-review-room)
- [Change Autopilot (CAB)](#-change-autopilot-cab)
- [Auditor Autopilot](#-auditor-autopilot)
- [Emergencies](#-emergencies)
- [Readiness](#-readiness)
- [Rule packs and your own rules](#-rule-packs-and-your-own-rules)
- [Administration](#%EF%B8%8F-administration)
- [Hard locks](#-hard-locks)

---

## 👥 Two-person rule

- **Deep involvement check.** VaultGate looks at the creators, editors, assignees and owners of the ticket, its linked tickets, the parent epic and every version of the linked Confluence pages, up to 2 steps back (configurable from 1 to 3).
- **AI loophole closed.** Whoever asked an AI assistant to write code for a ticket counts as its author.
- **AI agents never approve.** Bots and agents are refused, and their human owner counts as an author.
- **Contractor guard.** Contractors can never approve, and contractor work on sensitive code needs a senior full-time lead.
- **Quorum by risk.** Each release is scored LOW / MEDIUM / HIGH / CRITICAL from banking areas (payments, ledger, customer data), protected code paths and past incidents. Critical releases need security and compliance sign-offs.
- **Buddy rings and rubber stamps.** Flags pairs who keep approving each other, and approvals given in seconds.

## 🔗 Approval integrity

- **Tamper-evident receipt chain.** Every approval writes a SHA-256-fingerprinted receipt chained to the one before, with race-safe numbering. Change one letter and the chain breaks at that receipt.
- **Confluence chain anchor.** The newest fingerprint is written to a Confluence page whose history VaultGate can't change, so even a fully rebuilt chain is detected.
- **Changed after approval.** Edits to the ticket or spec after sign-off are detected and shown as a diff, and the release can be sent back automatically.
- **Approved = shipped.** The deploy pipeline reports what went live, and a different commit is flagged.
- **Bypass detector.** A ticket that reaches an approval status without the VaultGate check is recorded permanently and flagged.
- **NOT CHECKED.** If part of a release can't be read (a restricted spec, an API error), it's never treated as clean. By default the approval is refused.

![Receipt chain detecting a tampered receipt](images/06-receipt-chain-tamper-detected.png)

## 🔍 Review room

In one place, the approver sees what happens on approval, the spec changes since the last approved version, the ticket text, the pull requests and changed files, the risk and readiness, and who was involved.

VaultGate quietly records which sections were opened, for which version and for how long, plus an optional note, and freezes this into the receipt. Patterns such as "never opened" or "very quick" become **observations for auditors, never penalties**. A bank can also require the Review room before approving.

## 🚦 Change Autopilot (CAB)

| Lane | When | What's needed |
|---|---|---|
| **STANDARD** | Matches a verified standard-change template (never above MEDIUM risk) | An independent approver, with no CAB meeting |
| **NORMAL** | Everything else | A CAB member among the approvers |
| **EMERGENCY** | Break-glass | An override with a mandatory review |

A ticket claims a template with a `std-<id>` label, and VaultGate **verifies** the claim (risk, every readiness check, no contractors). Change Autopilot also includes a CAB agenda builder (published to Confluence) and lead time per lane.

![Change Autopilot](images/07-change-autopilot.png)

## 📋 Auditor Autopilot

Paste an auditor's request list as CSV (`id, keyword, period, tag, project`). Each request is answered from the receipt chain:

| Status | Meaning |
|---|---|
| **OK** | Evidence found, and every control passed |
| **EXCEPTION** | Evidence found, but a control failed, named by its control id |
| **NOT_CHECKED** | Part of the release couldn't be read when it was approved |
| **GAP** | No evidence. It's never shown as OK |
| **INVALID** | The row couldn't be understood. It's never guessed |

It publishes a Confluence response page with a JSON pack containing the whole chain, which the auditor can verify offline with [`verify-audit-pack.mjs`](../vaultgate/tools/verify-audit-pack.mjs). It also has an audit scorecard, receipt search, seeded random samples the auditor can re-run, and rule tags.

## 🚨 Emergencies

- **Break-glass** needs a typed reason or an incident. The release is marked temporary, a review ticket is created with a deadline, and everything is recorded.
- The **independent reviewer** validator stops the person who used or approved the override from closing its review.

## ✅ Readiness

VaultGate checks for a linked ticket or spec, a rollback plan, testing evidence, a security review for high risk, no open blocking tickets, and no unticked items in the linked spec's checklist. Required items block approval, and the rest are suggestions.

## 📚 Rule packs and your own rules

- **One-click standards:** ISO/IEC 27001:2022, PCI DSS v4.0, SOX ITGC and EU DORA, plus a regional example (RBI) that shows how a bank adds its own regulator. **View rules** shows exactly what each pack turns on. Packs only ever tighten settings.
- **Your own rule pack:** write your bank's rules as a JSON file. Fixed code checks every line (no AI):
  - rules can only be made **stricter**,
  - unknown fields, or any weakening, reject the whole file,
  - people are never taken from a file, and hard locks never change,
  - you see a preview of every change, a second admin approves it, and it's recorded in the chain with the file's SHA-256 fingerprint.

## 🛠️ Administration

- **Home:** status, headline numbers, an automatic **setup checklist** with "Show me how" and "Fix" buttons, recent activity, alerts, and one-click Jira searches (`vaultgateState = "DRIFT"`).
- **Guard the guard:** settings changes need a second Jira admin and are recorded in the chain.
- **Control self-test:** runs 17 attack and control scenarios against the live rules on your own site.
- **Also:** a freeze calendar, rule change radar, access cleanup, a replay scan of past releases, incident trace-back, a leadership risk board and a weekly summary page.

## 🔒 Hard locks

These can't be switched off by any setting, admin or pair of admins:

| Lock | Meaning |
|---|---|
| **Fail-closed** | If VaultGate can't finish its check, the approval is refused. It never allows on error. |
| **AI and bots never approve** | Not even with an emergency override. |
| **No approval without a receipt** | Every approval writes a receipt, and an approval that skipped VaultGate is itself recorded and flagged. |

![Hard locks in VaultGate settings](images/09-settings-hard-locks.png)
