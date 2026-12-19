# 🔐 Security, privacy and Marketplace readiness

[← Back to README](../README.md)

## Runs on Atlassian

VaultGate runs entirely on Atlassian's cloud (Forge):

- **No egress:** no data is sent to any outside server.
- **No remote back end, no web trigger, no outside AI.**
- **All data stays in Forge storage**, and the CI signing secret uses Forge's encrypted secret storage.

## Security model

- **Read as the user.** The issue panel, the agent and the MCP tools read ticket data with the user's own permissions, so people only see what Jira already lets them see.
- **Admin tools check admin rights** on every call.
- **Fail-closed.** Any error during a check refuses the approval.
- **Two admins for settings.** Settings changes need a second Jira admin and are recorded in the tamper-evident chain.
- **AI can't approve.** No tool, agent or MCP client can approve, submit code evidence or change settings.
- **Offline verification.** Auditors can check an exported audit pack themselves:
  ```bash
  node vaultgate/tools/verify-audit-pack.mjs <pack.json>
  ```

## Personal data: removing closed accounts without breaking the audit trail

VaultGate stores Atlassian account IDs (who wrote and who approved) because that's the evidence. It follows Atlassian's **personal data reporting** process:

1. Once a week, VaultGate asks Atlassian which stored accounts have been **closed**.
2. Each closed account's ID is replaced with an anonymous placeholder (`closed-account-3`) **everywhere** in VaultGate's storage.

There's a catch: receipts are fingerprinted, so simply blanking an ID would look exactly like tampering. VaultGate solves it like this:

```
 1. Write a "privacy removal" record into the chain, listing which receipts
    will be cleaned and the fingerprint each one will have afterwards
 2. Clean those receipts (each keeps its original link in the chain)
 3. Verify: a cleaned receipt is accepted ONLY if a privacy removal
    record vouches for its exact new fingerprint
```

The result: **an official removal is visible and checkable, and a secret edit is still caught as tampering.** This is covered by automated tests for tampering, forged removal notes, repeat runs and a second closure later.

- Code: [`vaultgate/src/lib/record/privacy.js`](../vaultgate/src/lib/record/privacy.js)
- Privacy policy: [`vaultgate/PRIVACY.md`](../vaultgate/PRIVACY.md)

## Marketplace readiness

| | |
|---|---|
| **Marketplace listing** | [VaultGate on the Atlassian Marketplace](MARKETPLACE_LINK) |
| **Production deploy** | ✅ Deployed and installed |
| **Runs on Atlassian** | ✅ No egress, no remote back end |
| **Privacy policy** | ✅ [`vaultgate/PRIVACY.md`](../vaultgate/PRIVACY.md) |
| **Personal data reporting** | ✅ Weekly, with the chain kept verifiable |
| **Terms and support** | ✅ [`marketplace/TERMS.md`](../marketplace/TERMS.md) · [`marketplace/SUPPORT.md`](../marketplace/SUPPORT.md) |
| **Least privilege** | ✅ Every scope in [`manifest.yml`](../vaultgate/manifest.yml) is commented with the feature that needs it |
| **Quality** | ✅ 188 automated tests and an in-product control self-test |
