# VaultGate for AI coding assistants

Lets any MCP-compatible AI coding assistant follow the bank's release rules **while it
writes code**:

- **Before editing**: it asks VaultGate for the bank's rules for the files it is about to change
  (for example "card-encryption code needs 2 independent sign-offs and a security review").
- **After writing code for a ticket**: it records that *you* asked an AI to write it. You then count as an
  author of that release, so you cannot approve it. This closes the "the AI wrote it, so I can approve it"
  loophole.
- **Before suggesting a merge or deploy**: it checks whether the release is cleared to ship, and stops if
  VaultGate says NO.

VaultGate's tools run on Atlassian (Forge). The assistant reaches them through Atlassian's hosted MCP
server. Nothing is installed on your machine except this configuration.

## 1. A Jira admin turns the tools on (once per site)

Atlassian Administration → **Apps** → **Sites** → your site → **Connected apps** → **VaultGate** → turn on
the tools to expose to external AI clients (at least `get-bank-rules`, `register-ai-change`,
`check-release`, `can-i-approve`, `get-code-evidence`, `my-releases`,
`what-changed-after-approval`, `explain-control`, `verify-receipt`; admins may add `check-rule-file`).

External access is off by default. See Atlassian's guide:
https://support.atlassian.com/organization-administration/docs/configure-tools-for-an-external-mcp-server/

## 2. Each developer connects their assistant (once)

Add a remote MCP server (HTTP transport) in your assistant's MCP settings:

```
name: vaultgate
url:  https://mcp.atlassian.com/forge/f817f080-49e5-4581-a0ff-4a5a982ad6c2
```

Then sign in when the assistant asks. Atlassian shows a consent screen: pick your site, review the tools,
approve. Every tool call runs with **your own** Jira permissions.

(For a different installation of VaultGate, use `https://mcp.atlassian.com/forge/<app id>`, where the app
id is the part after `ari:cloud:ecosystem::app/` in `manifest.yml`.)

## 3. Add the rules to your repository

- Copy the block from [`assistant-rules-snippet.md`](assistant-rules-snippet.md) into the instructions
  file your assistant reads from the repository (for example `AGENTS.md`).
- Optional: if your assistant supports skills, add the [`vaultgate-guard`](vaultgate-guard) folder to its
  skills directory, so it has the full step-by-step procedure.

## What it looks like

> **You:** Fix the retry limit for PAY-12 in `src/payments/upi/retry.ts`.
>
> **Assistant:** VaultGate rule for `src/payments/`: payments code is HIGH risk and needs 2 independent
> sign-offs. *(edits the file)* I recorded with VaultGate that you asked me to write this code for PAY-12,
> so you count as an author and cannot approve PAY-12. Ask an independent person to approve it.

## Notes

- VaultGate decides with fixed rules. The assistant only relays what VaultGate returns.
- If a tool is refused (not exposed by your admin, or you lack Jira access), the assistant must say so and
  must not claim the step happened.
- Rovo MCP and external MCP access are Atlassian Preview features.
