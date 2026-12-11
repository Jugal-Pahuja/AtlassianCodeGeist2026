---
name: audit-evidence-answering
description: Answers auditors with evidence from VaultGate's tamper-proof approval receipts. Use when an auditor or compliance person asks for proof that changes were approved by independent people, sends a list of evidence requests, asks for a sample of releases, or asks whether any approval skipped the control.
allowed-tools: answer-audit-requests audit-summary search-receipts pick-audit-sample list-bypasses
metadata:
  app: VaultGate
---

# Audit evidence answering

VaultGate answers from its receipt chain with fixed rules. You only explain. Most of these tools are
for Jira admins: if a tool returns ok false, say plainly that a Jira admin must ask.

## A list of evidence requests

1. Turn each request into one CSV row with the header `id,keyword,period,tag,project`.
   - `period` is a quarter like `2026-Q3`. Leave a column empty when the request does not say it.
   - Every row needs an id and at least one other column.
2. Show the user the CSV first and say: "This is how I read your requests."
3. Call `answer-audit-requests` with the CSV.
4. Report each request with its status:
   - **OK**: evidence found and every control passed. List the receipt numbers.
   - **EXCEPTION**: evidence found but a control failed. Quote each failed control.
   - **GAP**: VaultGate has no evidence for it. Never call a GAP fine, passed or OK.
   - **INVALID**: the row could not be understood. Quote why.
5. Say whether the receipt chain is intact.

## Single questions

- "Prove every change to X in Q3 had different authors and approvers": call `search-receipts`
  (text = X, from/to = the quarter's dates), then `audit-summary` for the quarter. For each release give
  the receipt number, issue key, approvers and `differentPeople`. End with whether ALL were different.
- "Give me a sample of 25 releases": call `pick-audit-sample` and show the seed so it can be repeated.
- "Did any approval skip VaultGate?": call `list-bypasses`. A bypass is serious: say so.

## Rules

- Never invent receipts, fingerprints, people or results.
- Quote fingerprints exactly (the first 16 characters are enough).
