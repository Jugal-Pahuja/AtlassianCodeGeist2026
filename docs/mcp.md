# 🔌 Atlassian MCP for AI coding assistants

[← Back to README](../README.md)

AI assistants now write a lot of a bank's code. VaultGate's MCP server, **VaultGate Release Guard**, makes those assistants follow the bank's release rules **while they work**, and closes a loophole no approval system handled before:

> *"The AI wrote it, so I'm not the author, so I can approve it."*

With VaultGate, whoever asked the AI to write the code **counts as its author**.

---

## How it works

```
 Claude Code / Cursor / Rovo Studio / any MCP client
                     │
                     ▼
   Atlassian hosted MCP endpoint
   https://mcp.atlassian.com/forge/<app id>
                     │
                     ▼
   VaultGate (rovo:mcp module, runs on Atlassian)
```

Nothing is installed on the developer's machine apart from the MCP configuration, and no data leaves Atlassian.

---

## 15 tools across the developer's day

| When | Tool | What the assistant does |
|---|---|---|
| **Before writing code** | `get-bank-rules` | Learns the rules for the files it's about to change, for example *"card-encryption code needs 2 independent sign-offs and a security review"* |
| **After writing code** | `register-ai-change` | Records that **you** asked an AI to write code for the ticket, so you can't approve that release |
| **Before merge / deploy** | `check-release` · `can-i-approve` | Stops and says so if VaultGate says NO |
| **In CI / CD** | `register-commit` · `report-deployment` | Pins the exact approved commit and flags the release if different code went live |
| **Day to day** | `my-releases` · `what-changed-after-approval` · `find-approvers` · `get-change-lane` · `get-code-evidence` · `get-review-record` | Answers *"What's blocking my releases?"* and *"Why was PAY-12 sent back?"* |
| **Trust and compliance** | `verify-receipt` · `explain-control` · `check-rule-file` | Checks a receipt's fingerprint, its chain link and its Confluence anchor; explains a control; checks a draft rule file without applying it |

**AI can read, and it can register AI-written code.** It can **never** approve a release, submit code evidence or change settings.

---

## Open-source skill for third-party agents

[`vaultgate/integrations/coding-assistants/vaultgate-guard/SKILL.md`](../vaultgate/integrations/coding-assistants/vaultgate-guard/SKILL.md) is a drop-in skill for any agent that supports skill files. It teaches the assistant **when** to call each VaultGate tool while it codes.

| File | Use it for |
|---|---|
| [`vaultgate-guard/SKILL.md`](../vaultgate/integrations/coding-assistants/vaultgate-guard/SKILL.md) | Agents that load skills |
| [`assistant-rules-snippet.md`](../vaultgate/integrations/coding-assistants/assistant-rules-snippet.md) | Assistants that use a rules file instead |
| [`README.md`](../vaultgate/integrations/coding-assistants/README.md) | The 2-minute setup guide for admins and developers |

The Rovo skills in [`vaultgate/skills/`](../vaultgate/skills/) are open-source `SKILL.md` files too.

---

## Setup

1. **A Jira admin, once per site:** Atlassian Administration → Apps → Sites → your site → **Connected apps** → **VaultGate** → turn on the tools to share with external AI clients. They're off by default.
2. **Each developer, once:** add the remote MCP server in the assistant's settings and drop in the skill.

Full steps: [`vaultgate/integrations/coding-assistants/README.md`](../vaultgate/integrations/coding-assistants/README.md)
