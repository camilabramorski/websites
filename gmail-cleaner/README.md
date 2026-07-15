# 🧹 Gmail Cleaner v2

A dashboard that cleans your Gmail from your iPhone — **fast, few taps, and
nothing is ever deleted without a confirm.**

It runs as a Google Apps Script inside your own Google account: no servers, no
third parties, nothing to pay, and your emails never leave Google (except the
optional AI summary — see below).

## What's new in v2

- **Dashboard first**: opens straight to category counts — *Promotions older
  than 3 months: ~1,240 · Social: ~800 · Old unread: ~3,100…*
- **2 taps to clean a whole category**: Delete all → Yes. No more one card per
  sender (that's now an optional "By sender" drill-down with checkboxes and
  select-all).
- **~50–100× faster deletes**: uses the Gmail API's `batchModify` (500 emails
  per call) instead of the slow thread-by-thread method. Thousands of emails
  take under a minute.
- **Mark all as read**: for the old-unread pile, when you want inbox zero
  without deleting.
- **Smarter digest**: headlines matching your field (bacteria, microbiome,
  phage, AMR… — editable list) are pulled into a highlighted **🧫 In your
  field** section, with the matched keyword tagged. The optional AI summary now
  writes two sections — *relevant to your work* and *genuinely
  innovative/interesting* — and skips routine filler.
- **Cleaner iOS-style design** with progress bars.

## Safety rules (unchanged)

- "Delete" always means **move to Trash** — 30 days to undo in Gmail → Trash.
- ⭐ Starred emails are never touched.
- Every bulk action needs a confirm tap; categories are whitelisted server-side.
- Verification codes are only labeled (under **Codes**), never deleted.

## Setup (once, ~10 minutes, easier on a computer)

1. Go to **[script.google.com](https://script.google.com)** → **New project**, name it "Gmail Cleaner".
2. In the editor:
   - Replace `Código.gs` contents with `Code.gs` from this folder.
   - **＋ → HTML**, name it exactly `Index`, paste in `Index.html`.
   - **⚙️ Project Settings** → enable **"Show appsscript.json manifest file"**, then replace `appsscript.json` with the one here. *(This enables the Gmail API advanced service — required for v2's speed.)*
   - If the editor still complains that `Gmail` is not defined: in the left sidebar click **Services ＋** → choose **Gmail API** → Add.
3. **Deploy → New deployment → Web app**: *Execute as: Me*, *Who has access: Only myself* → Deploy → authorize.
4. Open the URL on your iPhone in Safari → **Share → Add to Home Screen**.

### ⚠️ After ANY code change

The live app runs a frozen snapshot. To push changes:
**Implantar → Gerenciar implantações → ✏️ → Versão: Nova versão → Implantar.**
(Same URL keeps working.)

## Customizing

Everything is at the top of `Code.gs`:

- `jobKeywords` — what counts as "your field" in digests.
- `digestSenders` — newsletters that get digest-then-delete. Add any:
  ```js
  { name: 'The Economist Espresso', from: 'espresso@economist.com' }
  ```
- `CATEGORIES` — the dashboard cards. Each is just a Gmail search query, so you
  can add your own, e.g. big attachments:
  ```js
  { id: 'big', emoji: '🐘', name: 'Bigger than 10 MB, older than 1 year',
    desc: 'Storage hogs.', q: 'larger:10M older_than:1y' }
  ```
- `promoOlderThan` idea: duplicate the promotions card with `older_than:1m` if
  you want to be more aggressive.

## Optional: AI summaries of your newsletters

Without a key, the digest already separates **🧫 In your field** headlines
(keyword-matched) from everything else. With a Claude API key you also get a
written summary: concrete findings relevant to your work + only the genuinely
innovative items from the rest.

1. Get a key at [platform.claude.com](https://platform.claude.com).
2. **⚙️ Project Settings → Script properties → Add**: `ANTHROPIC_API_KEY` = your key.

A month of Nature Briefing costs a few cents per digest.

## Notes & limits

- Counts marked **~** are Gmail estimates; the exact number appears as the
  delete runs.
- "By sender" samples the first 500 emails of a category — for huge categories,
  delete and scan again to see the next senders.
- If a long run ever stops (Apps Script has a 6-minute per-call limit, which
  chunking normally avoids), just tap the button again — it resumes where it
  left off.
