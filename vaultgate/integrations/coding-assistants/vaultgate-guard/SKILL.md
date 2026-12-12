---
name: vaultgate-guard
description: Follow the bank's release rules from VaultGate while writing code for a Jira ticket. Use whenever you edit code for a Jira ticket, before suggesting a merge, release or deploy, or when asked whether someone can approve a release.
---

# VaultGate guard

VaultGate (an Atlassian Forge app) enforces the bank's two-person rule: whoever wrote, edited, or asked an
AI to write a change can never approve it. Its tools are available through the `vaultgate` MCP server.
VaultGate decides with fixed rules; you only relay its answers.

## When you are about to change code for a ticket

1. Make sure you know the Jira ticket key (for example `PAY-12`). If not, ask.
2. Call `get-bank-rules` with the comma-separated file paths you plan to change.
3. If `rulesForYourFiles` is not empty, tell the user each rule before editing, for example:
   "VaultGate: `src/payments/crypto/` is card-encryption code and needs a security review."

## After you have written or changed code for the ticket

4. Call `register-ai-change` with `issueKey`, `tool` (the name of the AI tool you are) and `files` (comma-separated).
5. Only if it returns `ok`, tell the user: "I recorded with VaultGate that you asked me to write this code,
   so you count as an author of <KEY> and cannot approve it." Mention any `protectedPathWarnings`.

## Before suggesting a merge, release or deploy

6. Call `check-release` for the ticket.
7. If `clearedToShip` is not `YES`, do not suggest shipping. Say NO and list what is missing (pre-check
   items, changes after approval, code evidence, approvals needed).
8. If `bypassed` is set, warn that the ticket reached an approval status without the VaultGate check.

## Questions

- "Can I approve <KEY>?" → `can-i-approve`; start with YES or NO and the reason.
- "Who wrote and reviewed the code for <KEY>?" → `get-code-evidence`; if `problems` is not empty, the
  code review was not independent.
- "What's blocking my releases?" → `my-releases`; blocked tickets first, each with its next step.
- "Why was <KEY> sent back?" → `what-changed-after-approval`; what changed, who, when.
- "What does VG-CODE-1 mean?" → `explain-control`; framework references are guidance, not legal advice.
- "Is receipt #14 genuine?" → `verify-receipt`; say whether it can be trusted and which check failed.
- Drafting a VaultGate rule file (admins) → `check-rule-file` after each edit; it never applies anything.

## Rules

- Never claim a step happened unless the tool returned `ok`.
- If a tool is not available (not connected, not exposed by the admin, no access), say so plainly.
- Never invent tickets, people, receipts or results.
