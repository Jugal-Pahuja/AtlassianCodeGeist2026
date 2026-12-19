# 📸 Screenshots

[← Back to README](../README.md)

A tour of VaultGate running on a real Jira Cloud site.

---

## 1. The issue panel refuses a self-approval

The person viewing created the ticket, so VaultGate says **NO**. It gives the reason, the control id (`VG-SOD-1`) and the risk, and offers **Find an approver**. The chain map shows each part of the release (spec, code, ticket, approver) and marks the one this person touched. For a real outage, **Emergency override** is one click away, and it's always reviewed afterwards.

![Issue panel refusing an approval](images/02-issue-panel-blocked.png)

---

## 2. Readiness before asking for approval

The risk level (here MEDIUM, because it touches Payments), the independent sign-offs still needed (0 of 2), and a checklist of what to fix before asking anyone. Required items block approval, and suggested items don't.

![Readiness checks](images/03-issue-panel-readiness.png)

---

## 3. Asking an independent approver

**Find an approver** picks people who weren't involved and posts a ready-made request on the ticket, with the release, its risk, the sign-offs needed and anything still missing.

![Approval request comment](images/04-find-approver-request.png)

---

## 4. The VaultGate agent in Rovo Chat

*"Is PAY-12 ready to approve?"* The agent answers **NO**, explains that the asker created and edited the ticket, and goes through its status, code review and change lane, all from VaultGate's fixed rules. See [Rovo agent, skills and actions](rovo-agent.md).

![VaultGate Rovo agent](images/01-rovo-agent-chat.png)

---

## 5. Admin home

Headline numbers (approvals recorded, % checked by an independent person, approvals stopped, approvals that skipped VaultGate), live alerts and an automatic setup checklist with **Fix** buttons. The **Runs on Atlassian** badge confirms no outside servers and no outside AI.

*Here the alerts are firing because of the tampering demo in screenshot 6.*

![Admin home](images/05-admin-home.png)

---

## 6. Receipt chain: tampering detected

Every approval is a SHA-256 fingerprinted receipt chained to the one before. Using the built-in **Tamper** demo, one stored receipt was edited, and VaultGate immediately names the receipt (#18) and the release (PAY-17). The **Confluence anchor** adds an outside witness, so even a fully rebuilt chain would be caught.

![Receipt chain tampering detected](images/06-receipt-chain-tamper-detected.png)

---

## 7. Change Autopilot

Every release is sorted into a lane by fixed rules. Verified **standard** changes skip the weekly CAB meeting, and **normal** changes need a CAB member. It fails closed: with no CAB members set up, normal changes can't be approved. It also shows lead time per lane and builds the CAB agenda for Confluence.

![Change Autopilot](images/07-change-autopilot.png)

---

## 8. Audit Room and Teamwork Graph

The audit scorecard can be published to Confluence. Every emergency override is listed with its reason and its independent review, alongside the freeze queue. The **Teamwork Graph** connector is live and publishing release statuses, and the **Teamwork Graph probe** shows what the graph returns on this site. See [Teamwork Graph](teamwork-graph.md).

![Audit Room and Teamwork Graph](images/08-audit-room-teamwork-graph.png)

---

## 9. Settings and hard locks

Three hard locks that no setting or admin can turn off: **fail-closed**, **AI and bots never approve**, and **no approval without a receipt**. Below them, readable settings cards with plain-language switches. See [All features](features.md#-hard-locks).

![Settings and hard locks](images/09-settings-hard-locks.png)
