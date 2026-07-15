# 🧹 Gmail Cleaner

A little app that cleans your Gmail from your iPhone — **but never deletes anything
without asking you first.**

It runs as a Google Apps Script inside your own Google account: no servers, no
third parties, nothing to pay, and your emails never leave Google (except the
optional AI summary — see below).

## What it does

| Section | Behavior |
|---|---|
| 🛍️ **Old ads & promotions** | Groups old Promotions-tab emails by sender and asks, e.g. *"Delete 523 emails from fnac?"* — you tap **Yes, delete** or **Skip** per sender. |
| 📰 **Newsletters (Nature Briefing…)** | Builds a **monthly digest** of all headlines (plus a real AI summary if you add a Claude API key), emails it to you, and only *then* asks whether to delete the originals. |
| 🔐 **Verification codes** | Finds "your code is…" emails and files them under a **Codes** label (Gmail's version of a tab). Always kept, never deleted. |
| 🔁 **Password reset emails** | Finds "reset your password" emails, groups them by sender, and deletes them **only after you approve**. |

Safety rules baked in:

- "Delete" always means **move to Trash** — Gmail keeps trashed mail 30 days, so you can undo.
- ⭐ Starred emails are never touched.
- Every deletion is per-sender and requires a tap on **Yes, delete**.

## Setup (once, ~10 minutes, easier on a computer)

1. Go to **[script.google.com](https://script.google.com)** while logged into your Gmail account and click **New project**.
2. Name it "Gmail Cleaner".
3. In the editor:
   - Replace the contents of `Code.gs` with the `Code.gs` file from this folder.
   - Click **＋ → HTML**, name it exactly `Index`, and paste in `Index.html`.
   - Click **⚙️ Project Settings** → check **"Show appsscript.json manifest file"**, go back to the editor, and replace `appsscript.json` with the one from this folder.
4. Click **Deploy → New deployment → Web app**:
   - *Execute as*: **Me**
   - *Who has access*: **Only myself**
   - Click **Deploy** and authorize the permissions it asks for (it needs Gmail access — that's the whole point 🙂).
5. Copy the web app URL it gives you.

### On your iPhone

1. Open the URL in Safari (log in with the same Google account).
2. Tap **Share → Add to Home Screen**. Now it's an app icon 📱.

## Customizing

Everything is at the top of `Code.gs` in the `CONFIG` object:

- `promoOlderThan` — how old an ad must be before it's proposed for deletion (`3m` = 3 months; try `6m` or `1y` to be more conservative).
- `digestSenders` — the newsletters that get the digest-then-delete treatment. Add any newsletter:
  ```js
  { name: 'The Economist Espresso', from: 'espresso@economist.com' }
  ```
- `codesLabel` — the label name for verification codes.
- The `CODE_TERMS` / `RESET_TERMS` lists already cover English, Portuguese, and French.

## Optional: real AI summaries of your newsletters

Without any setup, the digest is a clean list of every headline with links —
already enough to delete the originals without losing anything.

If you'd like a **written summary of the month** (grouped by theme) at the top of
the digest, add a Claude API key:

1. Get an API key at [platform.claude.com](https://platform.claude.com).
2. In your Apps Script project: **⚙️ Project Settings → Script properties → Add script property**
   - Property: `ANTHROPIC_API_KEY`
   - Value: your key
3. That's it — the next digest will include the ✨ summary section. (This sends the
   newsletters' text to Anthropic's API for summarization; a month of Nature
   Briefing costs a few cents.)

## Notes & limits

- Scans look at up to ~400 conversations per tap to stay fast; for a huge backlog just tap **Scan** again after deleting — the next batch appears.
- Big deletions run in chunks of 100 with a progress counter, so they never time out.
- If Gmail asks you to re-authorize after a while, that's normal for personal Apps Script projects — just tap through it.
