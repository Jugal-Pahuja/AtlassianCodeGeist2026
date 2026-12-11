---
name: release-approval-check
description: Full approval check of one Jira release ticket under the bank's two-person rule. Use when someone asks whether a release can be approved or shipped, who may approve it, whether the code review was independent, or what is still missing before approval.
allowed-tools: check-release can-i-approve get-code-evidence get-change-lane find-approvers get-review-record
metadata:
  app: VaultGate
---

# Release approval check

VaultGate decides with fixed rules. You never decide, guess or soften a result. You run the steps
below, then explain the result in plain words. Every fact you state must come from a tool result.

## Steps

1. **Status.** Call `check-release` with the issue key.
   - If `bypassed` is set: say first that the ticket reached an approval status WITHOUT the VaultGate
     check, so it is not a valid approval. Stop and recommend a Jira admin checks the workflow.
   - If `clearedToShip` is YES: say so with the receipt number, then go to step 5.
2. **The person asking.** Call `can-i-approve`. Start the answer with YES or NO and the reason.
3. **Code.** Call `get-code-evidence`.
   - `problems` not empty: the code review was NOT independent. Quote each problem.
   - `failedVerification` not empty: an attestation failed verification (possible tampering).
   - `required` true and `available` false: it cannot be approved until CI sends signed code evidence.
   - `unlinkedPeople` not empty: these code authors are not linked to Jira users yet.
4. **Lane.** Call `get-change-lane`. If `autopilotOn`, say STANDARD (no CAB meeting needed) or NORMAL
   (a CAB member must be one of the approvers), with the reasons exactly as returned.
5. **Next step.**
   - Not approvable by the asker: call `find-approvers` and list the top 3 with the reason for each.
   - Already approved: call `get-review-record` and say how each approver reviewed it.

## Answer format

- Line 1: the verdict in one sentence (for example "NO: you wrote the linked spec, so you cannot approve PAY-12").
- Then short bullets: missing items, code review, lane, who can approve.
- Never claim something is approved unless `check-release` returned `clearedToShip` YES.
- Never invent people, receipts, pull requests or fingerprints.
