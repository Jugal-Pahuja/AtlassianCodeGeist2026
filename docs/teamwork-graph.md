# 🕸️ Teamwork Graph, both ways

[← Back to README](../README.md)

VaultGate **writes** each release's approval status into Atlassian's Teamwork Graph, and **reads** team data back from it.

```
                 ┌──────────────────────────┐
  VaultGate ───► │      Teamwork Graph      │ ───► Rovo Search / Rovo Chat
  release status │                          │      "Is PAY-12 cleared?"
                 │                          │
  VaultGate ◄─── │  Atlassian Teams, people │
  team check     └──────────────────────────┘
```

---

## ✍️ Writing to the graph: the "VaultGate Release Status" connector

A `graph:connector` module publishes every release's VaultGate status as it changes:

| Status | Meaning |
|---|---|
| **Cleared** | Approved by an independent person |
| **Changed after approval** | The ticket or its spec was edited after sign-off |
| **Sent back for re-approval** | Changed after approval and returned automatically |
| **Temporary** | An emergency override that still needs its review |
| **Shipped** | Went live as approved |
| **Shipped code is not the approved code** | The deploy pipeline reported a different commit |
| **Approval expired** / **Blocked** | No longer valid / refused |

**Why it matters:** anyone in the company can ask Rovo *"is PAY-12 cleared?"* and get VaultGate's answer without opening Jira or VaultGate.

- An admin turns it on once: Atlassian Administration → Connected apps → VaultGate → Connections → Connect.
- VaultGate then publishes every known status and keeps the graph in sync incrementally.
- Code: [`vaultgate/src/lib/atlassian/twg.js`](../vaultgate/src/lib/atlassian/twg.js)

![Teamwork Graph connected and publishing, with the Teamwork Graph probe](images/08-audit-room-teamwork-graph.png)

---

## 📖 Reading from the graph: Teamwork Graph API

VaultGate reads **Atlassian Teams** through registered (persisted) Cypher queries, called by key with `customQuery` and Atlassian's required named operations.

### Team check on every approval
If the approver shares an Atlassian team with someone who worked on the release, the issue panel says so and **the receipt records it for auditors**. Approvals between close teammates are exactly what auditors probe.

### Admin probe
Before any graph data is used, an admin can see exactly what the graph returns **on their own site**: who created and reviewed pull requests, who is in which team, and which commits a ticket links to.

### The safety rule
Graph data is an **observation**. It can only make VaultGate **stricter**. It never allows an approval and never removes anyone from the "involved" list.

- Code: [`vaultgate/src/lib/atlassian/graph.js`](../vaultgate/src/lib/atlassian/graph.js)
- Every graph read runs as the user, so results follow their own permissions.
