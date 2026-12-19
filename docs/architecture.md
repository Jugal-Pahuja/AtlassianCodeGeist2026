# 🏗️ Architecture and testing

[← Back to README](../README.md)

## How the pieces fit

```
Jira workflow transition ──► validator.js ─┐
Issue / page events ───────► events.js ────┤
Issue panel / admin (UI Kit) ► resolvers.js ┼──► lib/rules/gate.js  (assess + decide, pure rules)
Rovo agent / skills / MCP ──► actions.js ───┤        │
Scheduled jobs ────────────► scheduled.js ─┘        ├─ rules/      evidence, two-person rule, policy, config, locks, controls
                                                     ├─ change/     code evidence, Review room, CAB, emergencies
                                                     ├─ record/     receipt chain, anchor, audit, self-test, privacy
                                                     ├─ reports/    Home, insights, risk board, replay, trace
                                                     └─ atlassian/  Jira, Confluence, Teamwork Graph APIs
```

**One decision engine.** The workflow validator, issue panel, Rovo agent and MCP tools all call the same `gate.js`, so every surface gives the same answer.

## Platform

| | |
|---|---|
| **Runtime** | Forge, Node.js 24, arm64 |
| **UI** | Forge UI Kit (issue panel and admin page) |
| **Storage** | Forge Key-Value Storage, plus encrypted secret storage for the CI signing secret |
| **Status in Jira** | Issue property `vaultgate`, searchable in JQL: `vaultgateState = "DRIFT"` |

## Forge modules

| Module | Used for |
|---|---|
| `jira:issuePanel` | YES / NO panel, Review room, chain map and drift diff on every ticket |
| `jira:adminPage` | Home, settings, audit, approvals and reports |
| `jira:workflowValidator` × 2 | Independent approver, and independent reviewer for emergencies |
| `jira:entityProperty` | JQL search by VaultGate status |
| `trigger` | Issue and Confluence page updates (receipts, drift, bypass detector) |
| `scheduledTrigger` × 4 | Daily sweep, hourly unfreeze, weekly summary, weekly personal data check |
| `rovo:agent` | The VaultGate agent |
| `rovo:skill` × 2 | `release-approval-check`, `audit-evidence-answering` |
| `rovo:mcp` | VaultGate Release Guard (15 tools) |
| `action` × 22 | Reusable tools for any Rovo agent |
| `graph:connector` | Release status in Teamwork Graph |

## Permissions

| Area | Scopes |
|---|---|
| Jira | `read:jira-work`, `write:jira-work`, `read:jira-user`, `manage:jira-project` |
| Confluence | `read:page:confluence`, `read:confluence-content.summary`, `read:space:confluence`, `write:page:confluence`, `write:confluence-file` |
| Teamwork Graph | `read:object:jira`, `write:object:jira`, `delete:object:jira`, plus read-only `read:graph:*` scopes |
| Platform | `storage:app`, `report:personal-data` |

---

## Testing

```bash
cd vaultgate && npm test
```

**188 automated tests** run the real handlers (validator, events, resolvers, actions) against in-memory fakes of Jira, Confluence and Forge storage. They cover:

- every decision rule and every hard lock
- the bypass detector
- signed code evidence: forged, copied, replayed and unmapped
- the receipt chain: tampering, deletion, a rebuilt chain caught by the Confluence anchor, and race-safe numbering
- closed-account removal that keeps the chain verifiable
- Auditor Autopilot statuses, the Review room and Change Autopilot lanes
- every control self-test scenario

The in-product **Control self-test** runs the same rules on the installed site, so a bank can check its own install at any time.

---

## Repository layout

```
README.md                    project overview
docs/images/                 logo and screenshots
docs/                        detailed documentation (you are here)
marketplace/                 listing text, terms, support, release checklist
vaultgate/
  manifest.yml               Forge app definition
  PRIVACY.md                 privacy policy
  src/
    validator.js             approval gate (workflow validator)
    reviewValidator.js       independent reviewer for emergency reviews
    events.js                receipts, drift, bypass detector
    resolvers.js             issue panel and admin page back end
    actions.js               Rovo actions and MCP tools
    scheduled.js             daily, hourly and weekly jobs
    frontend/                issue panel and admin page (UI Kit)
    lib/rules/               the decision: evidence, two-person rule, policy, hard locks, controls
    lib/change/              code evidence, Review room, Change Autopilot, emergencies
    lib/record/              receipt chain, anchor, audit, self-test, governance, privacy
    lib/reports/             Home, insights, risk board, replay, incident trace-back
    lib/atlassian/           Jira, Confluence and Teamwork Graph helpers
  skills/                    Rovo skills (SKILL.md)
  resource/agent/            Rovo agent instructions
  integrations/              open-source SKILL.md and setup for AI coding assistants
  tools/                     send-attestation.mjs (CI), verify-audit-pack.mjs (auditors)
  test/                      automated tests
```
