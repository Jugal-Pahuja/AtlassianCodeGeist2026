<!-- Copy this block into the instructions file your AI coding assistant reads (for example AGENTS.md). -->

## Release rules (VaultGate)

This repository's releases follow the bank's two-person rule, enforced by VaultGate in Jira. Use the
`vaultgate` MCP tools as follows. Never skip a step and never claim a step happened unless the tool
returned `ok`.

1. **Before you edit files for a Jira ticket**, call `get-bank-rules` with the file paths you plan to
   change. Tell me any rule that applies (for example protected payment or encryption code) before you
   start.
2. **After you write or change code for a Jira ticket**, call `register-ai-change` with the ticket key,
   the name of the AI tool you are and the changed file paths. Then tell me: "You are now recorded as an author
   of <KEY> and cannot approve it."
3. **Before you suggest merging, releasing or deploying**, call `check-release` for the ticket. If it does
   not return `clearedToShip: YES`, say NO and explain what is missing. Do not suggest shipping anyway.
4. If I ask whether I can approve a ticket, call `can-i-approve` and start your answer with YES or NO.
5. If I ask who wrote or reviewed the code, call `get-code-evidence`.
6. If I ask what is blocking my releases, call `my-releases`.
7. If I ask why a ticket was sent back or flagged, call `what-changed-after-approval`.

If you don't know the ticket key, ask me for it. VaultGate decides; you only relay its answer.
