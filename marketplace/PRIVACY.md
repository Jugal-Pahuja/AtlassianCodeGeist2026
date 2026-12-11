# VaultGate privacy policy

_Last updated: December 2026_

VaultGate is an Atlassian Forge app for Jira and Confluence. This policy explains what data it uses and
where that data lives.

## Summary
- **VaultGate runs entirely on Atlassian's Forge platform** ("Runs on Atlassian"). It has no servers of
  its own and sends no data outside Atlassian.
- **It uses no outside AI service.** Explanations in chat come from Atlassian Rovo inside your site.
- **The app's developers cannot see your data.**

## Data VaultGate processes
To check whether an approver is independent of a release, VaultGate reads, through Atlassian's APIs:
- Jira work items: keys, summaries, status, labels, links, parent, change history, comments it wrote,
  and issue properties (including signed code evidence your CI writes to `vaultgate-code`).
- Confluence pages linked from those work items: title, version history and authors, and page content
  (to compare versions and count open checklist items).
- Atlassian account IDs and display names of the people involved, and group membership used by your rules.

## Data VaultGate stores
Inside your site's Forge app storage (Atlassian-hosted, scoped to your installation):
- Approval receipts (who approved what, when, which versions, the risk, review evidence), each fingerprinted
  and chained so changes can be detected.
- Release status, change-after-approval findings, sign-offs, emergency override records, AI-change records
  registered by users or their AI tools, commit and deployment records, and Review room observations.
- Your VaultGate settings and the code-evidence signing secret (in Forge encrypted secret storage).

In your Atlassian products, VaultGate writes:
- Issue properties (status for Jira search), comments, and review work items it creates for emergency
  overrides.
- Confluence pages in the space your admin chooses (audit pages, weekly summary, chain anchor, CAB agenda).
- Optionally, status objects to Atlassian Teamwork Graph, if an admin connects it.

## Who can see it
Users see VaultGate information only for work items Jira lets them see; admin areas need Jira admin rights.
Data written to Jira and Confluence follows those products' own permissions.

## Retention and deletion
Data stays in your site until you remove it. When the app is uninstalled, Atlassian deletes the app's
Forge storage according to Forge's data retention rules. Content VaultGate wrote into Jira and Confluence
(comments, pages, properties) stays there and can be deleted by your admins.

## Data residency
Forge app storage follows Atlassian's Forge data residency support for your site.

## Contact
Questions about this policy: see [SUPPORT.md](SUPPORT.md).
