# 🤖 Rovo agent, skills and actions

[← Back to README](../README.md)

VaultGate brings its own Rovo agent. It also gives every other Rovo agent on the site its skills and actions to reuse.

**The golden rule: fixed rules decide, and AI only explains.** The agent can't approve, override or soften a result. It calls VaultGate's deterministic actions and puts their output into plain words.

---

## The VaultGate agent

Built for approvers, release managers and auditors. Ask it in Rovo Chat:

| Who asks | Example questions |
|---|---|
| **Approver** | *Can I approve PAY-12?* · *How was it reviewed before approval?* |
| **Engineer** | *What's blocking my releases?* · *Why was PAY-12 sent back?* · *Who can approve it?* |
| **Release manager** | *Is this release cleared to ship?* · *Is it a standard change, or does it need the CAB?* |
| **Security** | *Who wrote and who reviewed the code for PAY-12? Was the review independent?* · *Did any approval skip VaultGate?* |
| **Auditor** | *Prove every payments release this quarter had different authors and approvers* · *Answer these audit requests…* · *Is receipt #14 genuine?* |
| **Anyone** | *What does VG-CODE-1 mean?* |

- Instructions: [`vaultgate/resource/agent/prompt.txt`](../vaultgate/resource/agent/prompt.txt)
- 21 actions and 2 skills are attached to the agent.

![The VaultGate agent answering in Rovo Chat](images/01-rovo-agent-chat.png)

---

## Reusable skills

These are step-by-step procedures built only from VaultGate's own actions. Any agent that loads one follows exactly the same steps, so the answer is the same every time.

### [`release-approval-check`](../vaultgate/skills/release-approval-check/SKILL.md)
A full approval check of one release ticket:

```
check-release ──► can-i-approve ──► get-code-evidence ──► get-change-lane ──► next step
   status          YES / NO +        independent           STANDARD /        find-approvers  or
   + bypass?       reason            review? signed?       NORMAL / CAB      get-review-record
```

### [`audit-evidence-answering`](../vaultgate/skills/audit-evidence-answering/SKILL.md)
Turns an auditor's request list into evidence. The agent first shows the user how it read the requests, then answers each one as **OK**, **EXCEPTION**, **GAP** or **INVALID**. It never calls a gap "fine" and never guesses.

Tools: `answer-audit-requests` · `audit-summary` · `search-receipts` · `pick-audit-sample` · `list-bypasses`

---

## 22 reusable actions

Every action is a plain tool with typed inputs, so **any Rovo agent on the site can call it**, not only VaultGate's own agent.

| Group | Actions |
|---|---|
| **Release status** | `check-release` · `can-i-approve` · `find-approvers` · `get-change-lane` · `my-releases` · `what-changed-after-approval` |
| **Code and AI** | `get-bank-rules` · `register-ai-change` · `register-commit` · `report-deployment` · `get-code-evidence` |
| **Review and trust** | `get-review-record` · `verify-receipt` · `explain-control` |
| **Audit** *(Jira admins)* | `audit-summary` · `search-receipts` · `pick-audit-sample` · `answer-audit-requests` · `list-bypasses` |
| **Rule changes** | `find-affected-releases` · `draft-rule-tasks` · `check-rule-file` |

---

## Safe by design

- **Read as the user.** Ticket data is read with the caller's own Jira permissions, so the agent shows only what that person can already see.
- **Confirm before writing.** Write actions (`register-ai-change`, `register-commit`, `draft-rule-tasks`…) ask the user to confirm.
- **Drafts, not changes.** `draft-rule-tasks` only saves drafts. Nothing reaches Jira until a Jira admin approves it.
- **Admin-only tools check admin rights** on every call.
- **No paid or outside AI.** The decision is code; Rovo does the explaining.
