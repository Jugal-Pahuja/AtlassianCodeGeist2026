# 🏛️ Controls and frameworks

[← Back to README](../README.md)

Every VaultGate check has a **control id**. You'll see it on block messages, in audit answers, in the control self-test and in agent answers (*"What does VG-CODE-1 mean?"*).

| Control | What it checks |
|---|---|
| `VG-SOD-1` | Independent approver: nobody who touched any part of the release |
| `VG-SOD-2` | Contractors can't approve |
| `VG-CODE-1` | Independent code review: the author isn't the reviewer, and nothing is unreviewed |
| `VG-CODE-2` | Verified code evidence: signed, not forged or copied |
| `VG-EV-1` | Complete evidence: unreadable parts aren't treated as clean |
| `VG-READY-1` | Change readiness |
| `VG-QUORUM-1` | Enough independent sign-offs for the risk level |
| `VG-CAB-1` | CAB approval for normal changes |
| `VG-FREEZE-1` | Change freeze |
| `VG-AI-1` | AI agents never approve, and AI requesters count as authors |
| `VG-DRIFT-1` | No change after approval |
| `VG-LOG-1` | Tamper-evident approval record |
| `VG-LOG-2` | No approval outside the control |
| `VG-EMERG-1` | Emergency changes are reviewed |
| `VG-REVIEW-1` | Review evidence |

## Framework references

Each control lists related references from international frameworks, for example:

- **ISO/IEC 27001:2022:** A.5.3 (segregation of duties), A.8.32 (change management)
- **PCI DSS v4.0:** Req. 6.2.3.1, 6.5.1, 10.3.2
- **EU DORA:** Art. 9 (ICT change management)
- **SOX ITGC:** program change management
- **ITIL 4:** change enablement

One-click **rule packs** turn on the matching settings for ISO/IEC 27001, PCI DSS, SOX ITGC, DORA and a regional example (RBI). See [Rule packs](features.md#-rule-packs-and-your-own-rules).

> These references help a bank locate its evidence. They are guidance, not legal advice. Each bank maps them to its own control library.
