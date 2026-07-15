/**
 * Gmail Cleaner — approval-based mass delete + newsletter digests.
 *
 * Nothing is ever deleted without an explicit approval tap in the web app,
 * and "delete" always means "move to Trash" (recoverable for 30 days).
 *
 * Sections:
 *   1. Promotions/ads  — grouped by sender, deleted only after approval.
 *   2. Newsletters     — monthly digest emailed to you, then originals
 *                        deleted only after approval.
 *   3. Verification codes — labeled (kept forever), never deleted.
 *   4. Password resets — grouped by sender, deleted only after approval.
 */

const CONFIG = {
  // Promotions older than this are proposed for deletion. Gmail syntax: 1m, 3m, 6m, 1y...
  promoOlderThan: '3m',

  // Newsletter senders that get the digest-then-delete treatment.
  // Add more addresses here (one per entry).
  digestSenders: [
    { name: 'Nature Briefing', from: 'briefing@nature.com' },
    { name: 'Nature Briefing (alt)', from: 'nature@e-alert.nature.com' }
  ],

  // How far back the digest looks, in days (~1 month).
  digestDays: 35,

  // Label applied to verification-code emails. Shows up in Gmail's sidebar
  // like a tab. These emails are always kept.
  codesLabel: 'Codes',

  // Max threads examined per scan pass (keeps each call fast on iPhone).
  scanLimit: 400,

  // Threads moved to trash per chunk (the UI loops until done).
  deleteChunk: 100
};

// Search terms for verification codes (EN/PT/FR).
const CODE_TERMS = [
  '"verification code"', '"security code"', '"your code is"', '"login code"',
  '"one-time password"', '"one-time code"', 'OTP', '"2FA"',
  '"código de verificação"', '"código de segurança"', '"seu código"',
  '"code de vérification"', '"code de sécurité"', '"votre code"'
];

// Search terms for password reset / account recovery emails (EN/PT/FR).
const RESET_TERMS = [
  '"reset your password"', '"password reset"', '"reset password"',
  '"recover your account"', '"account recovery"', '"change your password"',
  '"redefinir senha"', '"redefinir sua senha"', '"recuperação de conta"',
  '"alterar sua senha"',
  '"réinitialiser votre mot de passe"', '"réinitialisation du mot de passe"'
];

// ---------------------------------------------------------------------------
// Web app entry point
// ---------------------------------------------------------------------------

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Gmail Cleaner')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

function promoQuery_() {
  return 'category:promotions older_than:' + CONFIG.promoOlderThan + ' -in:trash -is:starred';
}

function resetQuery_() {
  return 'subject:(' + RESET_TERMS.join(' OR ') + ') -in:trash -is:starred';
}

function codesQuery_() {
  return 'subject:(' + CODE_TERMS.join(' OR ') + ') -in:trash';
}

function digestQuery_(from) {
  return 'from:(' + from + ') newer_than:' + CONFIG.digestDays + 'd -in:trash';
}

// ---------------------------------------------------------------------------
// Scanning (read-only — never deletes anything)
// ---------------------------------------------------------------------------

/**
 * Scans a query and groups matching threads by sender.
 * Returns [{sender, email, count, latest}] sorted by count desc.
 */
function scanBySender_(baseQuery) {
  const groups = {};
  let start = 0;
  const pageSize = 100;

  while (start < CONFIG.scanLimit) {
    const threads = GmailApp.search(baseQuery, start, pageSize);
    if (threads.length === 0) break;

    threads.forEach(function (thread) {
      const msg = thread.getMessages()[0];
      const from = msg.getFrom(); // e.g. 'Fnac <newsletter@fnac.com>'
      const parsed = parseFrom_(from);
      const key = parsed.email.toLowerCase();
      if (!groups[key]) {
        groups[key] = { sender: parsed.name, email: parsed.email, count: 0, latest: '' };
      }
      groups[key].count += thread.getMessageCount();
      const date = thread.getLastMessageDate();
      if (!groups[key].latest || date > new Date(groups[key].latest)) {
        groups[key].latest = date.toISOString();
      }
    });

    start += pageSize;
    if (threads.length < pageSize) break;
  }

  const result = Object.keys(groups).map(function (k) { return groups[k]; });
  result.sort(function (a, b) { return b.count - a.count; });
  return result;
}

function parseFrom_(from) {
  const match = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  if (match) {
    return { name: match[1].trim() || match[2], email: match[2].trim() };
  }
  return { name: from.trim(), email: from.trim() };
}

/** Section 1 — old promotions/ads grouped by sender. */
function scanPromotions() {
  return { olderThan: CONFIG.promoOlderThan, groups: scanBySender_(promoQuery_()) };
}

/** Section 4 — password reset / recovery emails grouped by sender. */
function scanResets() {
  return { groups: scanBySender_(resetQuery_()) };
}

/** Section 2 — how many messages each digest sender has in the window. */
function scanNewsletters() {
  return CONFIG.digestSenders.map(function (s) {
    const threads = GmailApp.search(digestQuery_(s.from), 0, CONFIG.scanLimit);
    let count = 0;
    threads.forEach(function (t) { count += t.getMessageCount(); });
    return { name: s.name, from: s.from, count: count, days: CONFIG.digestDays };
  });
}

// ---------------------------------------------------------------------------
// Verification codes — label and keep (non-destructive)
// ---------------------------------------------------------------------------

/**
 * Finds verification-code emails and applies the Codes label so they appear
 * under their own "tab" in Gmail. Never deletes anything.
 */
function labelCodes() {
  const label = GmailApp.getUserLabelByName(CONFIG.codesLabel) ||
    GmailApp.createLabel(CONFIG.codesLabel);

  let labeled = 0;
  const pageSize = 100;

  // Always search from 0: the -label: filter drops what we just labeled.
  while (labeled < CONFIG.scanLimit) {
    const threads = GmailApp.search(codesQuery_() + ' -label:' + CONFIG.codesLabel, 0, pageSize);
    if (threads.length === 0) break;
    label.addToThreads(threads);
    labeled += threads.length;
    if (threads.length < pageSize) break;
  }

  return { labeled: labeled, label: CONFIG.codesLabel };
}

// ---------------------------------------------------------------------------
// Deletion (only ever called after the user taps Approve in the UI)
// ---------------------------------------------------------------------------

/**
 * Moves one chunk of threads matching the query to Trash.
 * The UI calls this repeatedly until done=true, showing progress.
 * kind: 'promo' | 'reset' | 'digest' — scopes the query server-side so the
 * client can never delete outside the approved categories.
 */
function deleteChunkForSender(kind, senderEmail) {
  const query = buildDeleteQuery_(kind, senderEmail);
  const threads = GmailApp.search(query, 0, CONFIG.deleteChunk);

  let messages = 0;
  threads.forEach(function (t) { messages += t.getMessageCount(); });

  if (threads.length > 0) {
    GmailApp.moveThreadsToTrash(threads);
  }

  return {
    trashedThreads: threads.length,
    trashedMessages: messages,
    done: threads.length < CONFIG.deleteChunk
  };
}

function buildDeleteQuery_(kind, senderEmail) {
  const from = 'from:(' + sanitizeEmail_(senderEmail) + ') ';
  switch (kind) {
    case 'promo':
      return from + promoQuery_();
    case 'reset':
      return from + resetQuery_();
    case 'digest':
      return from + 'newer_than:' + CONFIG.digestDays + 'd -in:trash';
    default:
      throw new Error('Unknown delete kind: ' + kind);
  }
}

function sanitizeEmail_(email) {
  // Allow only characters valid in an email address — blocks query injection.
  const clean = String(email).replace(/[^a-zA-Z0-9@._+\-]/g, '');
  if (!clean || clean.indexOf('@') === -1) {
    throw new Error('Invalid sender email: ' + email);
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Newsletter digest (Nature Briefing etc.)
// ---------------------------------------------------------------------------

/**
 * Builds a digest of the last month's emails from one sender, emails it to
 * you, and returns the count so the UI can then ask for delete approval.
 * Nothing is deleted here.
 */
function buildDigestAndSend(senderFrom) {
  const sender = CONFIG.digestSenders.filter(function (s) { return s.from === senderFrom; })[0];
  if (!sender) throw new Error('Sender not in digest list: ' + senderFrom);

  const threads = GmailApp.search(digestQuery_(sender.from), 0, CONFIG.scanLimit);
  const items = [];
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      items.push({
        date: msg.getDate(),
        subject: msg.getSubject(),
        html: msg.getBody(),
        plain: msg.getPlainBody()
      });
    });
  });

  if (items.length === 0) {
    return { count: 0, sender: sender.name };
  }
  items.sort(function (a, b) { return a.date - b.date; });

  const aiSummary = summarizeWithClaude_(sender.name, items); // null if no API key
  const html = buildDigestHtml_(sender.name, items, aiSummary);

  const me = Session.getActiveUser().getEmail();
  const subject = '📰 ' + sender.name + ' — monthly digest (' + items.length + ' emails)';
  GmailApp.sendEmail(me, subject, 'Your digest is in the HTML version of this email.', {
    htmlBody: html,
    name: 'Gmail Cleaner'
  });

  return { count: items.length, sender: sender.name, from: sender.from, subject: subject };
}

/** Extracts headline links from a newsletter's HTML body. */
function extractLinks_(html) {
  const links = [];
  const seen = {};
  const re = /<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const skip = /view (in|this).*browser|unsubscribe|privacy|manage.*preferences|sign up|advertis|contact us|feedback|read more|learn more|click here|twitter|facebook|linkedin|instagram|youtube/i;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length < 25 || text.length > 250) continue; // headlines, not buttons
    if (skip.test(text)) continue;
    if (seen[text]) continue;
    seen[text] = true;
    links.push({ url: m[1], text: text });
  }
  return links;
}

function buildDigestHtml_(senderName, items, aiSummary) {
  let html = '<div style="font-family:Georgia,serif;max-width:640px;margin:auto;color:#222">';
  html += '<h1 style="font-size:22px">' + senderName + ' — monthly digest</h1>';
  html += '<p style="color:#666">' + items.length + ' emails, ' +
    Utilities.formatDate(items[0].date, Session.getScriptTimeZone(), 'd MMM') + ' – ' +
    Utilities.formatDate(items[items.length - 1].date, Session.getScriptTimeZone(), 'd MMM yyyy') + '</p>';

  if (aiSummary) {
    html += '<div style="background:#f6f4ee;border-radius:8px;padding:16px;margin:16px 0">' +
      '<h2 style="font-size:16px;margin-top:0">✨ Summary of the month</h2>' +
      '<div>' + aiSummary.replace(/\n/g, '<br>') + '</div></div>';
  }

  html += '<h2 style="font-size:16px">All headlines</h2>';
  items.forEach(function (item) {
    const links = extractLinks_(item.html);
    html += '<h3 style="font-size:14px;color:#444;margin-bottom:4px">' +
      Utilities.formatDate(item.date, Session.getScriptTimeZone(), 'EEE d MMM') +
      ' — ' + escapeHtml_(item.subject) + '</h3><ul style="margin-top:4px">';
    links.slice(0, 15).forEach(function (l) {
      html += '<li style="margin-bottom:3px"><a href="' + l.url + '">' + escapeHtml_(l.text) + '</a></li>';
    });
    html += '</ul>';
  });

  html += '<p style="color:#999;font-size:12px">Generated by Gmail Cleaner. ' +
    'The original emails are only deleted if you approve it in the app.</p></div>';
  return html;
}

function escapeHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Optional: real AI summary via the Claude API
// ---------------------------------------------------------------------------

/**
 * Summarizes the month's newsletters with Claude, if an API key is set in
 * Project Settings → Script properties as ANTHROPIC_API_KEY.
 * Returns null (falls back to the headline digest) if no key is configured.
 */
function summarizeWithClaude_(senderName, items) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return null;

  // Cap input size: plain text of each email, truncated.
  let corpus = '';
  const maxTotal = 150000; // chars, well within the model's context window
  for (let i = 0; i < items.length && corpus.length < maxTotal; i++) {
    corpus += '=== ' + Utilities.formatDate(items[i].date, Session.getScriptTimeZone(), 'yyyy-MM-dd') +
      ' — ' + items[i].subject + ' ===\n' +
      items[i].plain.substring(0, 6000) + '\n\n';
  }

  const prompt =
    'Below is a month of "' + senderName + '" newsletter emails. Write a digest so the reader ' +
    'can safely delete the originals without losing the interesting information.\n\n' +
    '- Group by theme, not by email.\n' +
    '- Keep every genuinely notable finding, paper, or news item as a short bullet.\n' +
    '- Plain text only, no markdown symbols.\n\n' + corpus;

  try {
    const response = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      payload: JSON.stringify({
        model: 'claude-opus-4-8',
        max_tokens: 8000,
        thinking: { type: 'adaptive' },
        messages: [{ role: 'user', content: prompt }]
      }),
      muteHttpExceptions: true
    });

    if (response.getResponseCode() !== 200) {
      console.warn('Claude API error ' + response.getResponseCode() + ': ' + response.getContentText());
      return null;
    }
    const body = JSON.parse(response.getContentText());
    let text = '';
    (body.content || []).forEach(function (block) {
      if (block.type === 'text') text += block.text;
    });
    return escapeHtml_(text) || null;
  } catch (e) {
    console.warn('Claude API call failed: ' + e);
    return null; // digest still goes out with headlines only
  }
}
