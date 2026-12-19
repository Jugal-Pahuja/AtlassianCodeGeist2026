# 🚀 Install, set up and try it

[← Back to README](../README.md)

## Requirements

- Jira Cloud (Confluence is optional but recommended) and Jira admin rights
- To build it yourself: Node.js 22.23+ or 24.22+, and Forge CLI 16 (`npm install -g @forge/cli`)

## Build and deploy

```bash
cd vaultgate
npm install
npm test                       # 188 automated tests
forge deploy -e production
forge install -e production    # choose Jira, then run again for Confluence
```

## First-time setup (about 5 minutes)

Open **Jira settings → Apps → VaultGate**. The **Home** page lists every step and shows which ones are done.

![Admin home with the setup checklist](images/05-admin-home.png)

| # | Step | |
|---|---|---|
| 1 | **Add the approval check to your workflow.** Workflows → edit the release workflow → the approval transition → Rules → add **"VaultGate: independent approver"** → publish. Move any ticket through it once and the step turns green. | Required |
| 2 | **Choose a Confluence space** for audit pages (Settings → Audit & reports). | Recommended |
| 3 | **Emergency reviews:** add **"VaultGate: independent reviewer"** to the transition into Done. | Optional |
| 4 | **Change Autopilot:** turn it on, then add standard-change templates and CAB members. | Optional |
| 5 | **Code evidence:** generate the signing secret and add the CI step ([below](#signed-code-evidence-from-ci)). | Optional |
| 6 | **Teamwork Graph:** Atlassian Administration → Connected apps → VaultGate → Connections → Connect. | Optional |
| 7 | **MCP for coding assistants:** Connected apps → VaultGate → turn on external tools ([guide](../vaultgate/integrations/coding-assistants/README.md)). | Optional |

> Settings changes need a second Jira admin by default ("Guard the guard"). For a single-admin trial, switch that off first.

---

## ⚡ Try it in 5 minutes

Use two accounts: **A** creates the work, and **B** is independent.

1. **A** creates a ticket, links a Confluence spec and edits the spec.
2. **A** opens the ticket. The VaultGate panel says **NO**, gives the reason and suggests independent approvers.
3. **B** opens the **Review room**, then moves the ticket to approved. It goes through, and a receipt is written.
4. **A** edits the spec again. The release is marked **changed after approval** and sent back.
5. Admin → **Approvals → Control self-test → Run**: all 17 scenarios pass (16 attacks blocked, 1 control case allowed).
6. Admin → **Audit → Auditor Autopilot → Use sample → Check requests**.
7. **Rovo Chat → VaultGate agent:** *"Can PAY-1 be approved? Walk me through everything."*
8. **From an AI coding assistant over MCP:** *"What are the bank's rules for src/payments/crypto/keys.ts?"*
9. **Rovo Search:** look up the ticket's VaultGate status, published through Teamwork Graph.


---

## Signed code evidence from CI

Jira doesn't let apps read the pull requests in its Development panel, and many banks host code on their own servers. So the bank's CI **writes signed pull-request facts into the Jira ticket** (issue property `vaultgate-code`). Nothing calls into VaultGate from outside.

1. Admin → **Settings → Code evidence → Generate secret** (it's shown only once).
2. In CI, after a pull request is merged:
   ```bash
   VAULTGATE_SECRET=... JIRA_SITE=https://<site>.atlassian.net \
   JIRA_USER=<ci service account> JIRA_TOKEN=<api token> \
   node vaultgate/tools/send-attestation.mjs attestation.json
   ```
3. Map code identities (for example `github:priya-dev`) to Jira users in Settings.

VaultGate verifies the HMAC-SHA256 signature every time it checks the ticket, and forged, edited or copied evidence blocks approval. By default, HIGH and CRITICAL releases and protected code paths require code evidence once the secret is set up.
