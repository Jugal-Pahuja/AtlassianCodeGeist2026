# VaultGate: manual test checklist for the new work

This list covers everything added from **6 to 11 Dec 2026** (commits `bfb7195`, `11bc490` and `ddf6d1b`).
Tick each box as you go. If something fails, note **what you did, what you expected, what you saw**, and take a screenshot.

Automated tests already pass (`cd vaultgate && npm test` → **179 passing**). This checklist is about checking it on the **real Jira site**.

- **Site:** https://one-atlas-zsuy.atlassian.net
- **Environment:** development (deploy the latest `main` first; the deploy output must still say "eligible for the Runs on Atlassian program")
- **Admin page:** Jira ⚙️ **Settings → Apps →** **VaultGate** (left menu). It has 5 areas: **Home · Approvals · Change control · Audit · Settings**, each with small sub-tabs.
- **Ticket panel:** open any ticket (e.g. **PAY-1**) → the **VaultGate** section

---

## 0. Before you start

- [ ] **Jio users: turn on a VPN** (or set DNS to `1.1.1.1` / `8.8.8.8`). Jio's DNS blocks `*.atlassian-dev.net`, and VaultGate then shows **endless grey loading bars**. This is not an app bug.
- [ ] Pull the latest code: `git pull` on `main`.
- [ ] You need **two Jira accounts** for some tests: **Account A** creates or edits tickets, and **Account B** is an independent person who touched nothing. Mark which tests need B.
- [ ] For the code-evidence tests: Node.js 18+ and an **Atlassian API token** for your account (id.atlassian.com → Security → API tokens). Never paste the token into chat or into a file in the repo.
- [ ] **Settings changes may need a second admin.** If "Settings changes need a second Jira admin" is ON, every save becomes a *proposal* that a **different** admin must approve on the admin page. Either have Account B (as admin) approve, or switch that rule off first (which itself needs approval).

---

## 1. Ticket panel redesign

Open **PAY-1** → VaultGate section. (Hard refresh: Cmd+Shift+R.)

- [ ] **Status card** at the top: coloured card, big icon, headline (e.g. "You can't approve this release"), one sentence explaining why, and risk tags underneath.
- [ ] **"Find an approver"** button (blue) jumps to the **Approvers** tab.
- [ ] **Refresh** button reloads the panel.
- [ ] **Tabs:** Overview · Approvers · Readiness · Evidence. The active tab has a **blue underline** and blue bold text; others are grey with a hover highlight. Tabs show **count badges** (e.g. Approvers 5, Readiness 1/4).
- [ ] **Overview → chain map:** 4 boxes (Spec docs → Code → Ticket → Approver) joined by lines. Each box has an icon, title, short detail and a ✓ / ✕ / ⚠ status. The top edge and connecting line are coloured by status, and a box with a problem has a light red tint.
- [ ] **Overview → emergency card** (only when you are blocked): card with a red left edge, ⚠ icon, "Production outage right now?", explanation, red **Emergency override** button. Clicking it opens a dialog (**Cancel**, don't actually break glass unless testing F7).
- [ ] **Approvers tab:** "Why you are blocked" card listing each reason with a "Direct" tag; "Independent approvers" card with avatars, "why them" text and **Ask to approve** buttons; small ⓘ note at the bottom.
- [ ] **Readiness tab:** two side-by-side cards (Risk level, Independent sign-offs with progress bar), then the "Before you ask for approval" checklist with ✓/✕/⚠ icons, fix text and status tags.
- [ ] **Evidence tab:** "Who was involved" card (person, what they did, Direct / steps back), **Pull requests** card, and either a **Receipt** card (after approval) or a "No receipt yet" card with a lock icon.
- [ ] Footer: one small grey line "Runs on Atlassian · VaultGate data stays in your Atlassian cloud."
- [ ] **Plain field names:** in Evidence → Who was involved, edits read like "edited this ticket (agent session)", **not** "(AgentSession)".
- [ ] Check it looks right in **Jira dark mode** too (profile → Theme → Dark).

---

## 2. Hard locks (cannot be switched off)

### 2.1 Shown on the admin page
- [ ] Admin page → **Settings** → at the top, a grey box "Hard locks: these can never be switched off" with 3 lines: Fail-closed, AI and bots never approve, No approval without a receipt.
- [ ] The old **"Block approvals if VaultGate can't finish its check"** toggle is **gone** from Settings.

### 2.2 Bypass detector ("no approval without a receipt")
Needs: the **"VaultGate: independent approver"** validator added to the PAY workflow's approval transition, and used **at least once** (so VaultGate learns which status is the "approved" status).
- [ ] Do one normal approval through the transition that has the validator (VaultGate allows or blocks it, either is fine). This teaches it the guarded status.
- [ ] Now move a ticket into that **same status without the validator**, e.g. via a different transition that has no VaultGate check (create one temporarily if needed), or after temporarily removing the validator.
- [ ] Expected on that ticket:
  - [ ] a **comment**: "🚫 VaultGate: approved WITHOUT the VaultGate check… recorded permanently as bypass record #N"
  - [ ] panel status card is red: **"Approved without VaultGate"**, plus a red "Bypass record #N" alert
  - [ ] Admin page → **Change control → Change Autopilot** → "Approvals that skipped VaultGate" lists it; **Home** shows a red alert and the "skipped VaultGate" number
  - [ ] Admin page → **Approvals → Receipt chain** still says **chain intact** (the bypass record is part of the chain)
  - [ ] Admin page → **Audit → Audit Room** → scorecard has a line **"Approvals that skipped VaultGate: 1"** marked red
- [ ] **Restore the workflow** afterwards (put the validator back).

### 2.3 AI and bots never approve
- [ ] If you have a bot/app account that can transition tickets: try to approve with it → refused with "AI agents and bots can never approve releases". (Skip if no bot account can transition.)

---

## 3. Change Autopilot (replaces the weekly CAB meeting for low-risk changes)

### 3.1 Setup (admin page → Settings → Change control, and Settings → People & access)
- [ ] Turn ON **"Sort releases into lanes…"** (Change Autopilot).
- [ ] Paste into **Standard-change templates**:
  ```json
  [{"id":"copy","name":"Text / copy change","maxRisk":"LOW"}]
  ```
- [ ] Under **People → Change Advisory Board (CAB) members**, add **Account B** (or any user who is not you).
- [ ] Set **Audit Room → Confluence space key** (any space you can write to).
- [ ] **Save settings** (then get the proposal approved by a second admin if required).
- [ ] Validation check: try a template with `"maxRisk":"CRITICAL"` → after saving, the template's max risk shows **LOW** (templates are capped at MEDIUM; invalid values fall back to LOW). Try an invalid id like `"Bad Id!"` → the **whole** template list is rejected and the old one is kept. Put the good template back.

### 3.2 Admin → Change control → Change Autopilot
- [ ] Shows **On**, the number of CAB members and templates, and a table of templates with the label to claim each (`std-copy`).
- [ ] Remove all CAB members (temporarily) → a red box "No CAB members configured… NORMAL changes cannot be approved" appears. Put them back.
- [ ] **Lead time** table shows rows Standard / Normal / Emergency / Before Autopilot (mostly "—" until approvals happen).
- [ ] Type `PAY` → **Build agenda** → a table of open PAY tickets with Lane, Risk, Readiness, Sign-offs and "Why this lane".
- [ ] **Publish to Confluence** → a link appears → the Confluence page "VaultGate CAB agenda: PAY" has a "For CAB review" table and a "Standard changes" table.

### 3.3 Ticket panel with Autopilot on
- [ ] PAY-1 status card shows a **"Normal change · CAB"** tag.
- [ ] Readiness tab → **Change lane** card explains the lane, lists the reasons, and shows the CAB members it is waiting for.

### 3.4 NORMAL change needs a CAB member (needs Account B)
- [ ] On a ticket with no `std-` label: an independent non-CAB person approves → **refused** with a message about needing a **CAB member** (their sign-off is recorded).
- [ ] A CAB member who didn't work on it approves → **goes through**. Receipt comment appears.

### 3.5 STANDARD change skips the CAB (needs Account B)
Create a fresh ticket (e.g. PAY-2) that is low risk:
- [ ] Summary/description **without** payment words (no "payment", "upi", "card", "ledger"… so risk stays LOW).
- [ ] Add the label **`std-copy`**.
- [ ] Description includes: **"Rollback plan: revert the text."** and **"Tested on staging, QA passed."**
- [ ] **Link** it to another ticket (or a Confluence page).
- [ ] Panel → tag shows **"Standard change"**; Readiness → Change lane card says it matches "Text / copy change" and every rule passed.
- [ ] Account B (not a CAB member, didn't touch it) approves → **goes through without any CAB member**.
- [ ] Now remove the rollback line from a similar ticket → it falls back to **Normal change · CAB** with the reason "Not every readiness check is green (Rollback plan)".
- [ ] Add two labels `std-copy` and `std-other` → **Normal**, reason "exactly one is allowed".
- [ ] Label `std-nope` (a template that doesn't exist) → **Normal**, reason "not an approved standard-change template".

---

## 4. Auditor Autopilot (answers an auditor's request list)

Admin page → **Audit → Auditor Autopilot**.

- [ ] Click **Use sample** → the box fills with a CSV → **Check requests**.
- [ ] Totals show OK / exception / gap / invalid counts, and whether the **receipt chain is intact**.
- [ ] Each row shows Request, Status (**OK** green / **EXCEPTION** red / **GAP** yellow / **INVALID** grey), what was asked, evidence (receipt numbers) and the finding.
- [ ] A request with **no matching receipts** is a **GAP** ("VaultGate has no evidence for it"), **never OK**.
- [ ] Bad rows are **INVALID** with a clear reason. Try:
  ```
  id,keyword,period,tag,project
  A1,payment,2026-Q4,,PAY
  A1,duplicate,,,
  A2,,Q4 2026,,
  A3,,,,
  ```
  → second A1 = "Duplicate id", A2 = period must look like 2026-Q3, A3 = "Fill at least one of…".
- [ ] A header with an unknown column (e.g. `id,colour`) → whole list refused: "Unknown column(s)".
- [ ] After a few real approvals exist (from section 3), run `id,project` / `R1,PAY` → **OK** with the receipt numbers.
- [ ] If any receipt has a problem (self-approval in watch-only mode, unreviewed emergency override, changed after approval, a bypass record, or a non-independent code review), that request is **EXCEPTION** and lists the exact failed control.
- [ ] **Publish response to Confluence** → "Response published" with a page link and a **pack fingerprint**. The Confluence page has the table, and the JSON pack is **attached**.
- [ ] Download the attached JSON and verify offline: `node vaultgate/tools/verify-audit-pack.mjs vaultgate-audit-response.json` → **CHAIN INTACT**.

---

## 5. Code evidence (who wrote the code, who reviewed it)

How it works: the CI pipeline writes **signed** pull-request facts into the Jira ticket (hidden issue property `vaultgate-code`). VaultGate verifies the signature every time. Nothing calls into VaultGate from outside, so the app stays **Runs on Atlassian**.

### 5.1 Setup
- [ ] Admin page → **Settings → Code evidence** → **Generate secret** → a yellow box shows the secret **once**. Copy it, then click "I have stored it". Reload: it's **not shown again**, and the status says **Secret set**.
- [ ] **Settings → Code evidence** (same page):
  - minimum risk: leave `HIGH` (default) for now
  - **Code identity map**, e.g. (use real Atlassian account ids; you can find them in a user's profile URL):
    ```json
    [{"accountId":"<Account A id>","name":"A","ids":["github:alice-dev"]},
     {"accountId":"<Account B id>","name":"B","ids":["github:bob-dev"]}]
    ```
  - Save (and get it approved if needed).

### 5.2 Send an attestation (run in YOUR terminal, not in chat)
Create `attestation.json` (change `PAY-1` / logins as needed):
```json
{
  "provider": "github",
  "repository": "bank/payments-service",
  "issueKeys": ["PAY-1"],
  "pullRequest": {
    "id": "481", "title": "Test PR", "url": "https://github.com/x/y/pull/481", "state": "MERGED",
    "author": { "login": "alice-dev" },
    "approvers": [{ "login": "bob-dev" }],
    "mergeSha": "9f2c1e7a4b"
  },
  "commits": [{ "sha": "3a1b9c0d2e", "author": { "login": "alice-dev" } }],
  "files": ["src/app/text.ts"]
}
```
```
cd vaultgate
VAULTGATE_SECRET=<secret> JIRA_SITE=https://one-atlas-zsuy.atlassian.net \
JIRA_USER=<your email> JIRA_TOKEN=<api token> node tools/send-attestation.mjs ../attestation.json
```
- [ ] Script prints `PAY-1: attestation for bank/payments-service#481 written.`

### 5.3 What you should see
- [ ] PAY-1 → chain map **Code** box: `bank/payments-service#481`, status **✓ Independent review**.
- [ ] Evidence tab → **Pull requests** card: PR ref, MERGED tag, "1 independent review", author shown as Account A, reviewed by Account B, merged commit `9f2c1e7a4b`.
- [ ] Evidence → Who was involved: Account A "opened pull request bank/payments-service#481" and "wrote 1 commit…".
- [ ] **Account A (code author) tries to approve** → refused: "You opened pull request bank/payments-service#481".
- [ ] An independent person approves → goes through; the receipt comment shows **"Approved commit 9f2c1e7a4b"**.

### 5.4 Strictness checks (edit attestation.json and re-send each time)
- [ ] **Self-reviewed PR:** set `"approvers": [{ "login": "alice-dev" }]` → Code box **✕ Review not independent**, and **every** approver is refused ("the code review was not independent").
- [ ] **No reviewer:** `"approvers": []` → refused, "has no code-review approval".
- [ ] **Unknown author when evidence is required:** set minimum risk to `LOW` in Settings, use `"author": {"login":"stranger"}` → refused: "not linked to a Jira user… github:stranger". Add `stranger` to the identity map → allowed.
- [ ] **Required but missing:** with minimum risk `LOW`, on a ticket with **no** attestation → refused: "needs verified code evidence… no signed code attestation".
- [ ] **Protected path:** with the default protected path `src/payments/crypto/`, send `"files": ["src/payments/crypto/keys.ts"]` → risk becomes **CRITICAL** and code evidence becomes mandatory.
- [ ] **Wrong secret / tampering:** run the script with a wrong `VAULTGATE_SECRET` → panel shows red "Attestation 1 failed verification: Signature does not match…", Code box **✕ Evidence failed check**, and **nobody** can approve until it's fixed.
- [ ] **Copied evidence:** an attestation signed for `PAY-9` but placed on PAY-1 → refused "Evidence copied from another ticket is refused".
- [ ] **Rotate secret** (admin → Settings → Code evidence → Rotate) → existing attestations now **fail verification** (red) until re-sent with the new secret. The rotation appears under "Secret rotations" with who and when.
- [ ] Set minimum risk back to `HIGH` when done.

### 5.5 Auditor control
- [ ] After approving a release whose PR was self-reviewed (only possible in watch-only mode or before the rule applied), Auditor Autopilot marks it **EXCEPTION: Code review not independent**. (Optional: hard to set up on a real site.)

---

## 5b. Review room (see exactly what you are approving)

Added after the first checklist. Approvers review as they see fit; VaultGate only records what was reviewed. Nothing is blocked unless the bank switches on strict mode.

- [ ] Panel → a **Review room** tab (between Overview and Approvers).
- [ ] As an independent person (Account B) on a ticket you can approve: the status card shows a blue **"Review what you're approving"** button → it opens the Review room.
- [ ] Review room shows 6 sections, each with a **View** button: What happens when you approve · Spec changes · Ticket · Code · Risk and readiness · Who was involved. You can open them in **any order**; each opened one shows a green **Viewed** tag.
- [ ] **Spec changes:** before the first approval it shows the full page text ("first approval, full text"). After an approval, edit the Confluence page and open it again → it shows a **diff v(approved) → v(new)** with + / − lines.
- [ ] **Code** shows the pull requests, who wrote and reviewed them, and the changed files (needs a code attestation, see section 5).
- [ ] Top of the Review room shows "Viewed N of 6 sections · time".
- [ ] **Your note (optional)** → type something → **Save note** → "Saved with your review."
- [ ] Approve the ticket → Evidence tab → Receipt card → **"How it was reviewed"**: your name, sections viewed, time, your note.
- [ ] Approve another ticket **without** opening the Review room → it is **allowed** (default). The receipt shows "did not open the Review Room" plus an **Observation**.
- [ ] Admin page → **Approvals → Patterns** → **"How approvals were reviewed"** lists that observation.
- [ ] Auditor Autopilot (section 4) on that release → status stays **OK**, and the finding mentions "review observations". Observations never turn an answer into an exception on their own.
- [ ] **Strict mode:** **Settings → Rules → Review room** card → turn on "Approvers must open the Review room…" → save (second admin if required).
  - [ ] Approve without opening the Review room → refused politely: "please open the Review Room… then approve again".
  - [ ] Open the Review room, then edit the ticket summary, then approve → refused: "the work changed since you reviewed it".
  - [ ] Open the Review room again → approve → goes through.
  - [ ] Turn strict mode off again when done.
- [ ] **Settings → Rules → Review room** → **Note reviews quicker than (seconds)** per risk level: an approval faster than that becomes an observation ("Review took 8s for a HIGH risk change"), never a block.

---

## 5c. Send-back for re-approval, spinners and clearer messages (commit `11bc490`)

- [ ] **Refresh spinner:** ticket panel → status card → **Refresh** shows a spinner while it reloads.
- [ ] **Verify again spinner:** admin → **Approvals → Receipt chain** → **Verify again** shows a spinner while it re-checks.
- [ ] **Clearer Jira error:** as the ticket creator, try to approve → Jira's "Transition failed" box shows short sentences: *"VaultGate blocked this approval: you worked on this release. Why: … Next: ask an independent person…"*, not a wall of text.
- [ ] **Clearer pre-check error:** with "Block approval when a required pre-check item is missing" on, approve a ticket with no rollback plan → *"VaultGate pre-check failed. Missing: Rollback plan. Next: …, then try again."*
- [ ] **Send-back after a change:** an independent person approves a ticket. Then edit its **description** →
  - [ ] the ticket is **moved back** to the status it was in before approval
  - [ ] a comment says it was changed after approval and *"It was moved back to … and needs a fresh independent approval."*
  - [ ] the panel shows **"Sent back for re-approval"** and offers **Find an approver** again
  - [ ] the person who edited it **cannot** approve; the previous approver **can** (if they didn't make the change)
  - [ ] re-approving writes a **new receipt**; the old receipt is still in the chain (Approvals → Receipt chain: chain intact)
- [ ] Same test, but edit the **linked Confluence spec** instead of the ticket → same send-back.
- [ ] **Settings → Rules** → turn **off** "Send changed releases back for re-approval" → editing after approval only warns (red "Changed after approval"), the ticket stays where it is.
- [ ] **Settings change box:** with "Settings changes need a second Jira admin" on, save a setting → a blue box at the top says "Settings change waiting for approval", who proposed it and when, one card per changed setting, and "Can approve:" with the other admins who have opened VaultGate (or any other Jira admin). The proposer sees "Another Jira admin must approve this change." and a **Withdraw** button; another admin sees **Approve change** / **Reject**.
- [ ] **Rule packs:** Change control → Rule change radar → packs are grouped as **International standards** (PCI DSS v4.0, EU DORA, SOX ITGC) and **Regional example** (RBI, marked as an example to adapt, not a standard).
- [ ] Known open item: settings **switches show no visible name** (the toggle label is only read by screen readers). Note which switches are affected.

## 5d. Fixes from the code audit (commit `ddf6d1b`)

- [ ] **Rovo rule search respects permissions:** with a user who can't see project X, ask the VaultGate Rovo agent *"Which open releases mention card storage?"* → no tickets from project X appear. An admin who can see X does see them.
- [ ] **Rule-change drafts:** ask the Rovo agent to draft tasks for a project you **can't** access → refused ("You do not have access to Jira project …"). For a project you can access → draft saved.
- [ ] **No receipt for the wrong move:** this one is hard to set up by hand (it needs a second validator refusing the same transition). It is covered by an automated test; skip unless you have such a workflow.
- [ ] **Admin people pickers refresh:** change the CAB members (or contractors), get the change approved, then without reloading the page check the pickers show the new people.
- [ ] **Auditor table with duplicate ids:** paste a CSV with the same id twice → the table shows both rows correctly (second one INVALID "Duplicate id"), nothing jumbled.
- [ ] **Panel speed:** open the same ticket several times → it should feel the same or faster than before (buddy-ring results are now cached).

## 5e. Admin page redesign and setup checklist

- [ ] The admin page opens on **Home**: a coloured status card ("almost ready: N setup steps left" or "protecting your releases"), **4 number tiles** (approvals recorded, % independent, stopped in the last 30 days, skipped VaultGate), alerts if any, a **Setup** card and **Recent activity**.
- [ ] **Setup** card shows ✅ / ❌ / ⓘ per step with "N of 6 done" and a progress bar.
  - [ ] "Add the approval check to a workflow" → **Show me how** opens a 4-step guide and an **Open Jira workflows** button that goes to Jira's workflow settings.
  - [ ] After any ticket goes through the VaultGate transition once, Home → that step turns ✅ with the ticket and project.
  - [ ] "Choose a Confluence space" → **Fix** jumps to **Settings → Audit & reports**, where the space is a **dropdown** of real spaces.
  - [ ] "Generate the code evidence secret" → **Fix** jumps to **Settings → Code evidence**.
- [ ] **Recent activity** lists approvals, blocks (with the plain reason, e.g. "stopped: the approver worked on this release") and bypasses, newest first.
- [ ] Top tabs: **Home · Approvals · Change control · Audit · Settings** (blue underline on the active one). Home shows a red badge with the number of open setup steps.
- [ ] Each area has small **pill sub-tabs** (e.g. Approvals: Receipt chain · Patterns · Risk board). Every old screen is still there.
- [ ] **Settings** sub-tabs: Rules · Change control · Code evidence · People & access · Emergency · Audit & reports · Advanced. Each is made of cards.
- [ ] **Every switch has a visible name and a one-line explanation** next to it (fixes the invisible-label issue).
- [ ] **No JSON boxes** for templates, freeze windows, monthly freeze days and the code identity map: they are rows with **Add** / **Remove** buttons and dropdowns. (Only Settings → Advanced still has 3 rarely used JSON lists.)
- [ ] Add a standard-change template row (id `copy`, name, max risk LOW) → **Propose changes / Save changes** → after approval, reload: the row is still there.
- [ ] Add a freeze window with start `2026-12-30 18:30` and end `2027-01-01 18:30` → save → reload: same values.
- [ ] The **Save** bar at the bottom of Settings says whether a second admin must approve, and the button reads **Propose changes** in that case.

## 5f. Rovo agent knows the new features

Open Rovo chat → pick the **VaultGate** agent. Every answer must come from VaultGate (it never guesses).

- [ ] *"Is PAY-1 cleared to ship?"* → YES/NO first. On a ticket that skipped VaultGate (section 2.2) it must say it was approved **without** the VaultGate check.
- [ ] *"Is PAY-2 a standard change? Does it need the CAB?"* → lane + the exact reasons (with Change Autopilot on).
- [ ] *"Who wrote and who reviewed the code for PAY-1?"* → the pull request, author, reviewers; for a self-reviewed PR it says the review was **not independent**.
- [ ] *"How was PAY-1 reviewed before it was approved?"* → who opened the Review room, which sections, how long, notes, observations.
- [ ] As an **admin**: *"Answer these audit requests: 1) all payments changes in Q4 2026 2) all OPS changes"* → it first **shows the CSV it built**, then OK / EXCEPTION / GAP / INVALID per request. A GAP is never called OK.
- [ ] As an **admin**: *"Did any approval skip VaultGate?"* → count and list.
- [ ] As a **non-admin**, the last two are refused politely (admin only).
- [ ] The agent's suggested starters include *"Who wrote and who reviewed the code for this release?"* and *"Did any approval skip VaultGate?"*.

## 5g. Fresh-install behaviour for code evidence

- [ ] With **no** code evidence secret generated, a HIGH-risk release with no attestation is **not blocked**; the panel shows an information note "code evidence is not set up yet…", and Home shows the secret as a setup step.
- [ ] After generating the secret (Settings → Code evidence), the same release **is** blocked until CI sends signed evidence.
- [ ] Settings → Change control → add a freeze window with a bad date (e.g. "tomorrow") → **Save** shows a clear error ("start and end must look like 2026-12-30 18:30"); nothing is silently dropped.

## 5h. Control self-test, chain anchor, NOT CHECKED, control IDs

- [ ] **Control self-test:** admin → **Approvals → Control self-test** → **Run self-test** → every attack row shows **Blocked**, the last row (control case) shows **Allowed (expected)**, header says **17 of 17 passed**. Reload: the last run is still shown with its date and record number.
- [ ] The run appears in **Approvals → Receipt chain** as a self-test record, the chain stays intact, and Home's "approvals recorded" number does **not** go up.
- [ ] **Chain anchor:** with an Audit Room space set, **Approvals → Receipt chain → Anchor now** → status **Matches**, link opens the Confluence page "VaultGate chain anchor". Home → Setup shows "Chain anchored in Confluence" ✅.
- [ ] Edit that Confluence page and delete the `VAULTGATE-ANCHOR` line → reload admin → **Mismatch** and a red alert on Home. Click **Anchor now** again to restore.
- [ ] **NOT CHECKED:** link a ticket to a Confluence page VaultGate cannot read (a restricted page) → approving is refused: "could not read part of this release… Confluence page …". The Spec docs box says "1 doc not checked".
- [ ] Settings → **Rules** → turn **off** "Block approval when part of the release can't be read" → the same approval goes through; **Audit → Auditor Autopilot** on that release says **NOT_CHECKED** (not OK). Turn it back on.
- [ ] **Control IDs:** when blocked, the status card shows a small code like `VG-SOD-1`; hovering shows what it checks and related frameworks (ISO 27001, PCI DSS, DORA, SOX) with a "guidance, not legal advice" note. The Approvers tab shows the code next to each reason; self-reviewed pull requests show `VG-CODE-1`.
- [ ] **Audit answers** list failed controls as "VG-SOD-1: …"; the published Confluence response has a "Controls tested" table.
- [ ] **Readiness suggestions:** a ticket with an open "is blocked by" link shows **Suggested: No open blocking tickets (OPS-9)**; a linked spec with unticked checklist items shows **Suggested: Spec checklist complete**. Neither blocks approval.
- [ ] **Find tickets** buttons on Home open Jira search with the right JQL (e.g. Changed after approval → `vaultgateState = "DRIFT"`).

## 5i. Developer tools (Rovo agent and MCP)

- [ ] Rovo → VaultGate agent: **"What's blocking my releases?"** → lists your open tickets with VaultGate status and a next step; tickets you can't see never appear.
- [ ] **"Why was PAY-1 sent back?"** (after editing its spec post-approval) → says which spec and version changed, who, when, and that it needs a fresh independent approval. On a clean ticket: "Nothing was changed after approval."
- [ ] Optional (MCP bonus): a site admin exposes VaultGate's tools to external AI clients; connect an MCP-capable coding assistant to `https://mcp.atlassian.com/forge/<app id>` following `vaultgate/integrations/coding-assistants/README.md`, then run: get rules → register AI change → "can I approve PAY-1?" → **NO**.

## 5j. Teamwork Graph probe (decides whether we build graph features)

- [ ] Connect a test GitHub repo to the site (Jira → Apps → GitHub for Jira). Open a pull request whose title contains `PAY-1`; a **second account** reviews and approves it. Link both GitHub accounts to their Atlassian accounts if asked.
- [ ] Admin → **Audit → Audit Room** (bottom) → **Teamwork Graph probe** → ticket `PAY-1` → **Run probe**. Screenshot the whole table.
- [ ] Expected: "Connection" **Works**. For each other row, note **N found**, **0 found** or **Failed** plus the error text. Send the screenshot; it decides what we build next.

## 5k. Jugal's review round

- [ ] **Deploy reported twice:** report the same deploy (same ticket, commit, environment) twice → the panel's "Approved = shipped" card shows **one** row with "reported 2×" and the newest time; only one comment. PAY-15's old duplicate rows now show as one.
- [ ] **Approver Promise wording:** the three lines read "I reviewed the change itself (code, spec or settings), not only the ticket." / "I checked the rollback plan and it would undo this change." / "I did not work on this change and have no conflict of interest with those who did."
- [ ] **Rule packs:** ISO/IEC 27001:2022 is listed first under International standards; every pack has **View rules** showing exactly what it turns on.
- [ ] **Your own rule pack** (Change control → Rule change radar): **Start from the template** → **Check file** → preview cards of every change → **Propose these rules** → the blue box at the top asks a second admin. After approval the settings show the new rules and the receipt chain has a settings record named `Custom rule pack "…" (SHA-256 …)`.
- [ ] Guardrails: change the template to `"expiryDays": 365` → **Check file** says it would weaken the rule and nothing can be proposed. Add `"contractors": [...]` or `"failClosed": false` → rejected as "not a rule a file can set". Break the JSON → "Not valid JSON".

## 5l. Teamwork Graph teams and new agent / MCP tools

- [ ] Teamwork Graph probe: with the 3 query keys saved, **Your Atlassian teams** shows N found.
- [ ] **Shared team notice:** as an approver who is in the same Atlassian team as someone who worked on a ticket, open it → blue notice "You share a team with someone who worked on this" with that person. Approving still works exactly as before (it never blocks). The new receipt contains `teamOverlap`.
- [ ] Rovo agent: *"What does VG-CODE-1 mean?"* → control, what it checks, framework references, "not legal advice".
- [ ] Rovo agent: *"Is receipt #14 genuine?"* → genuine yes/no with fingerprint, link, chain and anchor checks.
- [ ] Rovo agent (admin): paste a rule file and ask *"Check this rule file"* → accepted or the list of problems; settings unchanged afterwards.

---

## 6. Things that must still work (quick regression)

- [ ] Self-approval still blocked (creator of PAY-1 can't approve it).
- [ ] Independent approval still writes a **receipt** comment and the panel shows "Cleared to ship" with Receipt #N.
- [ ] Editing the ticket description after approval → "Changed after approval" (red) and a Jira comment.
- [ ] Admin → **Approvals → Receipt chain**: chain intact. With **Demo mode** on (Settings → Advanced): Tamper → chain broken → Restore → intact.
- [ ] Admin → **Audit → Audit Room**: scorecard loads; Publish creates/updates the Confluence page.
- [ ] Rovo agent **VaultGate** still answers "Is PAY-1 cleared to ship?".
- [ ] The deploy output still says **"eligible for the Runs on Atlassian program"**.

---

## Known limits (not bugs)

- The panel shows the **lane** only when Change Autopilot is **on**.
- The bypass detector only guards statuses that the VaultGate validator has been asked about **at least once**.
- Code evidence comes **only** from signed attestations written by CI. Jira's Development panel (linked PRs) cannot be read by Forge apps in a supported way. Reading Bitbucket Cloud directly is planned next.
- By default, **HIGH and CRITICAL** releases need signed code evidence. Set the minimum to `NEVER` in Settings if you need to test those releases without CI.
