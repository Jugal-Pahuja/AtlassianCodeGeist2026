# Production, judges' install link and Marketplace: step by step

Do these in order. Steps marked 🧑 need you in a browser or terminal; nothing here needs new code.

## A. Production deploy 🧑
1. VPN on. From `vaultgate/`:
   ```
   forge deploy -e production --non-interactive
   ```
2. Check the output says **eligible for Runs on Atlassian**.

## B. Install link for judges 🧑
1. developer.atlassian.com → **Console** → **VaultGate** → **Distribution** (left menu).
2. Fill in the sharing details it asks for, choose to **share** the app, then copy the **installation link**
   for the **production** environment.
3. This link goes into the Codegeist submission ("installation link with instructions").

## C. Clean-site test (most important) 🧑
Reviewers and judges install on a fresh site, not ours.
1. Create a free Atlassian Cloud site (Jira + Confluence) with a different email.
2. Open the installation link from B and install.
3. Follow README section 7 **First-time setup** on that site, exactly as written. Note every step that was
   unclear or failed.
4. Run **Approvals → Control self-test** → 17 of 17.
5. Run the README section 8 **Try it** walkthrough with two accounts.
6. Send me anything that failed; fix before submitting.

## D. Marketplace partner account 🧑
1. marketplace.atlassian.com → **Become a partner** (or **Manage partner profile**). Free.
2. Fill in the partner (vendor) profile: name, contact email, website (the GitHub repo is fine).

## E. Publish the policy pages 🧑
The listing needs public URLs. Simplest: once the repository is public, use the GitHub links to
`vaultgate/PRIVACY.md`, `marketplace/TERMS.md` and `marketplace/SUPPORT.md`. Fill in the support contact in `SUPPORT.md` first.

## F. Create the listing 🧑
1. Partner profile → **Create new app** → choose **Forge app** → pick **VaultGate** from the developer
   console (the same app ID as `manifest.yml`).
2. Copy the texts from [`LISTING.md`](LISTING.md); upload the logo and screenshots.
3. Payment model: **Free**.
4. Fill in the **Privacy & security** questionnaire. Useful answers: runs on Atlassian, no external
   egress, no outside AI, data stored in Forge storage, no personal data leaves Atlassian.

## G. Submit for review 🧑
1. Submit the listing. Atlassian opens a **review ticket**.
2. Copy the **review ticket link** (or the listing link once approved) into the Codegeist submission
   under the Marketplace bonus. A submitted listing counts; approval is not required by the deadline.

## H. Keep it working through judging (5 Jan – 3 Feb 2027) 🧑
- Don't uninstall production or break the install link.
- Only deploy to production after the full test suite and a quick live check.
