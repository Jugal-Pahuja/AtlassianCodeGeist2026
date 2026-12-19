# VaultGate Privacy Policy

**Last updated:** 20 December 2026

This policy explains what information the VaultGate app ("VaultGate", "the app") handles when it is installed on an Atlassian Jira or Confluence Cloud site, and how that information is protected. VaultGate is provided by Manish Kajla ("we", "us").

## 1. Where VaultGate runs

VaultGate is built on Atlassian Forge and runs entirely on Atlassian's cloud infrastructure. It does **not** send data to any server outside Atlassian, and it does not use third-party analytics, advertising or tracking services. We, the vendor, have no access to your site's data.

## 2. What information VaultGate processes

To enforce the two-person rule and keep approval records, VaultGate reads the following from your Atlassian site:

- **Atlassian account IDs** of people who created, edited, own, approve or review Jira tickets and linked Confluence pages.
- **Display names**, which are used only to show readable names on screen.
- **Jira ticket details**, such as issue keys, summaries, statuses, change history and links.
- **Confluence page details** of pages linked to tickets, such as titles, page IDs and version history.
- **Release details you or your tools provide**, such as git commit IDs, deployment reports, AI-assisted change registrations and review notes.
- **App settings** chosen by your site administrators, such as rules, risk levels, freeze windows and rule packs.

VaultGate does **not** collect email addresses, passwords, payment details or any information from outside your Atlassian site.

## 3. Why VaultGate uses this information

The information is used only to provide the app's features:

- checking that the person approving a release did not work on it;
- writing tamper-proof approval receipts that auditors can verify;
- detecting changes made after approval;
- suggesting independent approvers;
- producing audit summaries, reports and Confluence audit pages for your administrators.

We do not sell, rent or share this information, and we do not use it for any other purpose.

## 4. Where it is stored

- **Approval receipts and settings** are stored in Atlassian Forge storage, which belongs to your site and is hosted by Atlassian.
- **Ticket status and comments** are written back to your Jira tickets as issue properties and comments.
- **Audit pages** are created in your own Confluence space if you use the audit feature.
- **Release status** is published to your site's Atlassian Teamwork Graph only if an administrator turns on the connector.

Atlassian's security and data residency commitments apply to all of this data. See https://www.atlassian.com/trust.

## 5. How long it is kept

- Data in Forge storage is kept while VaultGate is installed, because approval receipts are evidence for audits.
- When VaultGate is uninstalled, Atlassian deletes its Forge storage in line with Atlassian's Forge data retention policy.
- Comments, issue properties and Confluence pages that VaultGate wrote stay in your Jira and Confluence until you delete them.

## 6. Personal data reporting

VaultGate follows Atlassian's personal data reporting process. Once a week it asks Atlassian which of the accounts it stores have been closed. For each closed account, VaultGate replaces the account ID everywhere in its storage with an anonymous placeholder (for example "closed-account-3").

Approval receipts keep their tamper-proof protection when this happens. VaultGate adds a "privacy removal" entry to the receipt chain that records which receipts were cleaned, so auditors can still verify the whole chain.

## 7. Who can see the data

Only people who can use your Atlassian site can see VaultGate's information, according to your Jira and Confluence permissions. Audit reports and receipt searches are restricted to Jira administrators.

## 8. Your rights

Your organisation controls the data. Site administrators can delete it by uninstalling the app, and individuals can make requests about their data through their organisation's administrator or by contacting us.

## 9. Changes to this policy

If we change this policy, we will update it here and change the "Last updated" date.

## 10. Contact

For privacy questions, contact ramsaltman@gmail.com
