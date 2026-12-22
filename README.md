<p align="center">
  <img src="docs/images/logo.jpg" alt="VaultGate: Separation of duties, actually enforced." width="100%">
</p>

<p align="center">
  <b>The two-person rule for regulated releases, enforced across the spec, the ticket, the code and the approval,<br>with a tamper-evident record that auditors can verify themselves.</b>
</p>

<p align="center">
  <img alt="Atlassian Forge" src="https://img.shields.io/badge/Atlassian-Forge-0052CC?logo=atlassian&logoColor=white">
  <img alt="Jira and Confluence" src="https://img.shields.io/badge/Jira%20%2B%20Confluence-Cloud-0052CC?logo=jira&logoColor=white">
  <img alt="Rovo agent" src="https://img.shields.io/badge/Rovo-agent%20%C2%B7%20skills%20%C2%B7%20actions-6554C0">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-15%20tools-6554C0">
  <img alt="Teamwork Graph" src="https://img.shields.io/badge/Teamwork%20Graph-read%20%2B%20write-00875A">
  <img alt="Runs on Atlassian" src="https://img.shields.io/badge/Runs%20on-Atlassian-00875A">
  <img alt="Tests" src="https://img.shields.io/badge/tests-188%20passing-brightgreen">
</p>

<p align="center">
  <a href="https://developer.atlassian.com/console/install/f817f080-49e5-4581-a0ff-4a5a982ad6c2?signature=AYABeC7%2FZugtpyXE6E0YZ0WqKRYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAOvGcxB4FB20lDg2oJuR6IH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKJ%2Bs2bJG3UVO0F0HRdSXD1DODlcIY5AHAMKmtnIZQz8o0J7Tn5FBWlcNFu%2BuzdCEtlwfAvQIS9uDjFmzZ%2Fn9TtHRs%3D&amp;product=jira&amp;product=confluence"><img alt="Install VaultGate on Jira and Confluence" src="https://img.shields.io/badge/%E2%AC%87%EF%B8%8F%20Install%20VaultGate-Jira%20%2B%20Confluence-0052CC?style=for-the-badge&amp;logo=atlassian&amp;logoColor=white"></a>
</p>

<p align="center">
  <a href="#-the-problem">Problem</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-see-it-in-action">Screenshots</a> ·
  <a href="#-highlights">Highlights</a> ·
  <a href="#-built-across-the-atlassian-platform">Platform</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-documentation">Docs</a>
</p>

---

## 🎯 The problem

In banking, **the person who makes a change must never be the person who approves it.** Regulators require it, and auditors test it every year.

Jira's built-in approvals check **who is listed** on a ticket. They don't check **who actually touched the work**:

| The loophole | What really happened |
|---|---|
| 📝 The quiet spec edit | The "independent" approver edited the linked Confluence spec last week |
| 🧬 The parent epic | The approver wrote the epic this release belongs to |
| 🪞 The self-review | The developer's pull request was "reviewed" by themselves |
| 🤖 The AI ghostwriter | The approver asked an AI assistant to write the code, so on paper someone else is the author |

Meanwhile, banks spend **weeks every audit** collecting screenshots to prove their approvals were independent. And an approval where nobody really looks costs real money: in 2020, a bank wired about **$900 million instead of a $7.8 million** interest payment after a "six-eyes" approval.

**VaultGate closes every one of these gaps and proves it, automatically.**

---

## ⚙️ How it works

```mermaid
flowchart LR
    A([Someone moves a ticket<br/>to Approved]) --> B[Collect evidence<br/>ticket · epic · linked tickets<br/>Confluence versions · code · AI requests]
    B --> C{Fixed rules decide<br/>no AI}
    C -- "Approver touched the work" --> D[❌ Refused<br/>with the plain reason<br/>and who CAN approve]
    C -- "Independent" --> E[✅ Allowed]
    E --> F[🧾 Receipt written<br/>SHA-256 chained<br/>anchored in Confluence]
    F --> G[👀 Keeps watching<br/>spec or ticket changes<br/>→ sent back for re-approval]
```

1. **Collects the evidence:** the ticket and its history, linked tickets and the parent epic, every version of the linked Confluence specs, signed code evidence from CI, and anyone who asked an AI to write the code.
2. **Decides with fixed, explainable rules.** It never uses AI, so the same release always gets the same answer.
3. **Writes a tamper-evident receipt:** who approved, which version of every doc and ticket, which commit, the risk, and how it was reviewed.
4. **Keeps watching after approval.** If the spec or ticket changes after sign-off, the approval stops counting.

The workflow, the issue panel, the Rovo agent and the MCP tools all use **the same decision engine**, so every surface gives the same answer.

---

## 📸 See it in action

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/02-issue-panel-blocked.png" alt="VaultGate issue panel refusing an approval">
<p align="center"><b>The issue panel says NO</b>, with the reason and the control id. The chain map shows exactly which part of the release the person touched.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/01-rovo-agent-chat.png" alt="VaultGate Rovo agent answering in Rovo Chat">
<p align="center"><b>Ask the Rovo agent</b> <i>"Is PAY-12 ready to approve?"</i> It answers with the status, code review and CAB lane, all from VaultGate's rules.</p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/images/06-receipt-chain-tamper-detected.png" alt="Receipt chain detecting a tampered receipt">
<p align="center"><b>Tampering caught.</b> One stored receipt was edited, and the chain points to exactly where.</p>
</td>
<td valign="top">
<img src="docs/images/03-issue-panel-readiness.png" alt="Readiness checks before asking for approval">
<p align="center"><b>Readiness before approval:</b> risk level, independent sign-offs and a pre-approval checklist.</p>
</td>
</tr>
</table>

<p align="center"><a href="docs/screenshots.md"><b>➡️ See all screenshots</b></a></p>

---

## 🌟 Highlights

<table>
<tr>
<td width="50%" valign="top">

### 👥 Real two-person rule
Checks who **touched** the work (ticket, epic, linked tickets and every Confluence version), not just who's listed. Bots never approve, contractors are guarded, and quorum scales with risk.

</td>
<td width="50%" valign="top">

### 🧾 Tamper-evident receipts
Every approval is SHA-256 fingerprinted and chained, then anchored in Confluence history. Change one letter and VaultGate shows exactly where.

</td>
</tr>
<tr>
<td valign="top">

### 🔍 Review room
The approver sees exactly what they're approving: spec diffs, code, risk and who was involved. How they reviewed it is frozen into the receipt for auditors.

</td>
<td valign="top">

### 📋 Auditor Autopilot
Paste the auditor's request list and get every answer (OK, EXCEPTION, GAP or INVALID) straight from the chain, with a pack the auditor can verify offline. Weeks of screenshots become minutes.

</td>
</tr>
<tr>
<td valign="top">

### 🚦 Change Autopilot
Verified standard changes skip the weekly CAB meeting, and normal changes need a CAB member. Emergencies use break-glass with a mandatory independent review.

</td>
<td valign="top">

### 🕵️ Bypass detector and self-test
An approval that skips VaultGate is recorded and flagged forever. A built-in self-test runs 17 attack scenarios on your own site.

</td>
</tr>
<tr>
<td valign="top">

### 🔒 Hard locks
VaultGate fails closed. AI never approves, and there's no approval without a receipt. No setting, admin or pair of admins can turn these off.

</td>
<td valign="top">

### 📚 Compliance packs
ISO/IEC 27001, PCI DSS v4.0, SOX ITGC and EU DORA in one click, plus your own rule pack, which fixed code checks so it can only ever make rules **stricter**.

</td>
</tr>
</table>

➡️ **[See every feature](docs/features.md)** · **[Controls and frameworks](docs/controls.md)**

🧰 **There's more:** freeze calendar, watch-only mode, guard the guard, approver promise, Fast Lane, approved = shipped, buddy rings and rubber stamps, replay scan, incident trace-back, leadership risk board, access cleanup, Audit Room, auditor sample, rule change radar, JQL search and signed CI code evidence. **[Read how each one works →](docs/more-features.md)**

---

## 🧩 Built across the Atlassian platform

### 🤖 Rovo agent, skills and actions
A **VaultGate agent** answers *"Can I approve PAY-12?"*, *"Who reviewed the code?"* and *"Prove every payments release this quarter was independent."* **2 reusable skills** and **22 actions** let *any* Rovo agent on the site run the same checks.

> The agent never decides. It calls VaultGate's deterministic rules and explains the result in plain words.

➡️ [Rovo agent, skills and actions](docs/rovo-agent.md)

### 🔌 Atlassian MCP for AI coding assistants
**VaultGate Release Guard** gives Claude Code, Cursor, Rovo Studio and any other MCP client **15 tools**. The assistant learns the bank's rules **before** writing code, records that **you** asked for it (so you can't approve it), and checks clearance **before** suggesting a merge. It comes with an **open-source `SKILL.md`** that any third-party agent can drop in.

➡️ [Atlassian MCP for AI coding assistants](docs/mcp.md)

### 🕸️ Teamwork Graph, both ways
- **Writes:** every release's status (Cleared, Changed after approval, Shipped, Shipped code isn't the approved code…) goes into the graph, so **Rovo Search answers "is PAY-12 cleared?"** anywhere in Atlassian.
- **Reads:** Atlassian Teams. If the approver shares a team with the author, it's flagged and recorded for auditors.

➡️ [Teamwork Graph](docs/teamwork-graph.md)

### 🏪 On the Atlassian Marketplace
**[VaultGate on the Atlassian Marketplace](MARKETPLACE_LINK)**

It **runs on Atlassian** (no egress, no remote back end, no outside AI) and follows **personal data reporting**: closed accounts are removed weekly, *and the tamper-evident chain stays verifiable*.

➡️ [Security, privacy and Marketplace readiness](docs/security-privacy.md)

---

## 👤 Who it's for

| Role | What they get |
|---|---|
| **Approvers** | A clear YES or NO on every ticket with the exact reason, and a Review room |
| **Engineers** | Readiness checks before asking, and the best independent approvers to ask |
| **Change managers** | Change Autopilot: fewer CAB meetings, with no shortcuts |
| **Security and risk** | Hard locks, a bypass detector and emergency overrides that are always reviewed |
| **Auditors** | Evidence on demand, from a chain they can verify themselves |
| **AI coding assistants** | The bank's rules while they code, and the AI loophole closed |

---

## 🚀 Quick start

**Just want to use it?** [Install VaultGate on your Jira and Confluence site](https://developer.atlassian.com/console/install/f817f080-49e5-4581-a0ff-4a5a982ad6c2?signature=AYABeC7%2FZugtpyXE6E0YZ0WqKRYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBLhfJG%2Fp5shs5W7UX%2BOOlIAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFuD9rgjxnjrc%2BNXIAIBEIA7L4pHAMpSuUj6TNNoUK7QYkdygBGaBCUmwbonqX%2BHPzC5%2BZfubKEa%2FJDRZa%2BgwgqpdXRJqkkxpgcQdsgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH%2FjC%2B5ya6AHfUlElJfkoQNAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMx7ayU%2FEHxJ7C5p%2BjAgEQgDue1E5bgvI7brAlTqwS3azsA3lJG005FJo9Ys2EKfhEy9lPBwvKpDKgCHPSs%2FYiXfWghDFTVaEVOEM9LgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZNHHjGRTBgz8Oz2IhItoGUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzQehxkvS09Yj%2FDGmoCARCAO7R9%2FDjogiu7Sv0mQhaudrIJgjrFWQN88%2BFunva5pg1wTMnX1CdYCSxG084ipevzzaEj81jKm9EhzQpdAgAAAAAMAAAQAAAAAAAAAAAAAAAAAOvGcxB4FB20lDg2oJuR6IH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKJ%2Bs2bJG3UVO0F0HRdSXD1DODlcIY5AHAMKmtnIZQz8o0J7Tn5FBWlcNFu%2BuzdCEtlwfAvQIS9uDjFmzZ%2Fn9TtHRs%3D&product=jira&product=confluence) in one click.

**Building it yourself?**

```bash
cd vaultgate
npm install
npm test                       # 188 automated tests
forge deploy -e production
forge install -e production    # choose Jira, then run again for Confluence
```

Then open **Jira settings → Apps → VaultGate**. The **Home** page walks you through a 5-minute setup with a live checklist.

➡️ [Full setup, a 5-minute demo and the CI code evidence step](docs/setup.md)

---

## 📖 Documentation

| Page | What's inside |
|---|---|
| [📸 Screenshots](docs/screenshots.md) | A tour of the issue panel, Rovo agent, admin pages and audit tools |
| [✨ Features](docs/features.md) | Every feature in detail, plus the hard locks |
| [🤖 Rovo agent, skills and actions](docs/rovo-agent.md) | The agent, the 2 skills and the 22 actions |
| [🔌 Atlassian MCP](docs/mcp.md) | The 15 tools, the open-source `SKILL.md` and setup for assistants |
| [🕸️ Teamwork Graph](docs/teamwork-graph.md) | The status connector and the team check |
| [🏛️ Controls and frameworks](docs/controls.md) | Control ids and ISO 27001 / PCI DSS / DORA / SOX references |
| [🚀 Setup and demo](docs/setup.md) | Install, first-time setup, the 5-minute demo and CI code evidence |
| [🔐 Security and privacy](docs/security-privacy.md) | Runs on Atlassian, personal data reporting and Marketplace readiness |
| [🏗️ Architecture and testing](docs/architecture.md) | Modules, permissions, the 188 tests and the repository layout |

---

## 📝 Honest notes

- VaultGate can't edit Jira workflows itself, so an admin adds the validator once (the Home page shows how).
- Code evidence needs a CI step. Reading Bitbucket Cloud directly isn't built yet.
- Rovo skills and Rovo MCP are Atlassian Preview features.
- The framework references are guidance for finding evidence, not legal advice.

---

<p align="center">
  <img src="vaultgate/static/icons/shield.svg" width="40" alt="VaultGate shield"><br>
  <b>VaultGate</b><br>
  <i>Because "trust me" isn't an audit trail.</i>
</p>
