/**
 * Gmail Cleaner v2 — dashboard-style bulk cleanup + smart newsletter digests.
 *
 * Design (inspired by Mailstrom / Clean Email):
 *   - Opens to a dashboard of broad categories with counts. One tap + one
 *     confirm deletes a whole category. Optional per-sender drill-down with
 *     checkboxes for finer control.
 *   - Fast: uses the Gmail API (advanced service) — messages.list for counts
 *     and batchModify to trash up to 500 messages per call, plus parallel
 *     metadata fetches for sender scans.
 *
 * Safety (unchanged from v1):
 *   - Nothing is deleted without a confirm tap.
 *   - "Delete" = move to Trash (recoverable for 30 days).
 *   - Starred emails are never touched.
 *   - Verification codes are only labeled, never deleted.
 */

const CONFIG = {
  // Keywords that mark a newsletter headline as relevant to your work.
  // Edit freely — matching is case-insensitive, partial words OK.
  jobKeywords: [
    'bacteri', 'microbiome', 'microbiota', 'microbial', 'phage', 'bacteriophage',
    'antimicrobial', 'antibiotic', 'AMR', 'resistome', 'probiotic', 'prebiotic',
    'gut', 'pathogen', 'biofilm', 'fecal', 'virome', 'CRISPR', 'synthetic biology',
    'infection', 'E. coli', 'Salmonella'
  ],

  // Newsletter senders that get the digest-then-delete treatment.
  digestSenders: [
    { name: 'Nature Briefing', from: 'briefing@nature.com' },
    { name: 'Nature Briefing (alt)', from: 'nature@e-alert.nature.com' }
  ],

  // How far back the digest looks, in days (~1 month).
  digestDays: 35,

  // Label applied to verification-code emails (always kept).
  codesLabel: 'Codes',

  // Messages sampled when drilling down by sender.
  senderScanCap: 500,

  // Messages trashed per chunk (Gmail API max per batchModify is 1000).
  deleteChunk: 500
};

// Never touch trashed or starred mail.
const SAFE = ' -in:trash -is:starred';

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

/**
 * The dashboard categories. Each is one card with a count, a "Delete all"
 * button, and a per-sender drill-down.
 */
const CATEGORIES = [
  {
    id: 'promo_old', emoji: '🛍️', name: 'Promotions older than 3 months',
    desc: 'Old ads and offers from Gmail’s Promotions tab.',
    q: 'category:promotions older_than:3m'
  },
  {
    id: 'promo_all', emoji: '🏷️', name: 'All promotions',
    desc: 'Every email in the Promotions tab, including recent ones.',
    q: 'category:promotions'
  },
  {
    id: 'social', emoji: '💬', name: 'Social notifications',
    desc: 'Facebook, LinkedIn, Instagram… notification emails.',
    q: 'category:social'
  },
  {
    id: 'updates_old', emoji: '📦', name: 'Updates older than 6 months',
    desc: 'Order confirmations, receipts, alerts from the Updates tab.',
    q: 'category:updates older_than:6m'
  },
  {
    id: 'unread_old', emoji: '📥', name: 'Unread older than 6 months',
    desc: 'If you haven’t read it in 6 months, you probably never will.',
    q: 'is:unread older_than:6m', canMarkRead: true
  },
  {
    id: 'noreply', emoji: '🤖', name: 'No-reply senders, older than 6 months',
    desc: 'Automated mail from addresses you can’t even answer.',
    q: 'from:(noreply OR no-reply OR donotreply OR notifications) older_than:6m'
  },
  {
    id: 'resets', emoji: '🔁', name: 'Password reset emails',
    desc: 'Old "reset your password" links — useless after a day.',
    q: 'subject:(' + RESET_TERMS.join(' OR ') + ')'
  }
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
// Query helpers
// ---------------------------------------------------------------------------

function categoryById_(id) {
  const cat = CATEGORIES.filter(function (c) { return c.id === id; })[0];
  if (!cat) throw new Error('Unknown category: ' + id);
  return cat;
}

function digestSenderByFrom_(from) {
  const s = CONFIG.digestSenders.filter(function (x) { return x.from === from; })[0];
  if (!s) throw new Error('Sender not in digest list: ' + from);
  return s;
}

function sanitizeEmail_(email) {
  const clean = String(email).replace(/[^a-zA-Z0-9@._+\-]/g, '');
  if (!clean || clean.indexOf('@') === -1) throw new Error('Invalid sender email: ' + email);
  return clean;
}

/**
 * Builds the effective query for a delete/scan. Server-side only, so the
 * client can never delete outside the whitelisted categories.
 * id: a category id, or 'digest:<from>' for approved newsletter cleanup.
 * senders: optional array of emails to restrict to.
 */
function queryFor_(id, senders) {
  let base;
  if (id.indexOf('digest:') === 0) {
    const s = digestSenderByFrom_(id.substring(7));
    base = 'from:(' + sanitizeEmail_(s.from) + ') newer_than:' + CONFIG.digestDays + 'd';
  } else {
    base = categoryById_(id).q;
  }
  let q = base + SAFE;
  if (senders && senders.length) {
    q += ' from:(' + senders.map(sanitizeEmail_).join(' OR ') + ')';
  }
  return q;
}

function codesQuery_() {
  return 'subject:(' + CODE_TERMS.join(' OR ') + ') -in:trash';
}

// ---------------------------------------------------------------------------
// Dashboard overview — one fast pass, loads automatically on open
// ---------------------------------------------------------------------------

function getOverview() {
  const cats = CATEGORIES.map(function (c) {
    const n = countFor_(c.q + SAFE);
    return {
      id: c.id, emoji: c.emoji, name: c.name, desc: c.desc,
      count: n.count, exact: n.exact, canMarkRead: !!c.canMarkRead
    };
  });

  const newsletters = CONFIG.digestSenders.map(function (s) {
    const n = countFor_(queryFor_('digest:' + s.from));
    return { name: s.name, from: s.from, count: n.count, days: CONFIG.digestDays };
  });

  return { categories: cats, newsletters: newsletters, codesLabel: CONFIG.codesLabel };
}

/** Counts messages for a query: exact up to 500, estimated beyond. */
function countFor_(q) {
  const res = Gmail.Users.Messages.list('me', { q: q, maxResults: 500 });
  const ids = res.messages || [];
  if (!res.nextPageToken) return { count: ids.length, exact: true };
  return { count: Math.max(res.resultSizeEstimate || 0, ids.length), exact: false };
}

// ---------------------------------------------------------------------------
// Bulk actions (only called after a confirm tap in the UI)
// ---------------------------------------------------------------------------

/**
 * Moves one chunk (up to 500) of messages matching the category to Trash via
 * the Gmail API — one batchModify call per chunk. The UI loops until done.
 */
function trashChunk(id, senders) {
  const q = queryFor_(id, senders);
  return applyChunk_(q, { addLabelIds: ['TRASH'] });
}

/** Marks one chunk as read instead of deleting (unread category only). */
function markReadChunk(id) {
  const cat = categoryById_(id);
  if (!cat.canMarkRead) throw new Error('Mark-as-read not enabled for: ' + id);
  return applyChunk_(cat.q + SAFE, { removeLabelIds: ['UNREAD'] });
}

function applyChunk_(q, labelChanges) {
  const res = Gmail.Users.Messages.list('me', { q: q, maxResults: CONFIG.deleteChunk });
  const ids = (res.messages || []).map(function (m) { return m.id; });

  if (ids.length > 0) {
    Gmail.Users.Messages.batchModify({
      ids: ids,
      addLabelIds: labelChanges.addLabelIds || [],
      removeLabelIds: labelChanges.removeLabelIds || []
    }, 'me');
  }

  return { processed: ids.length, done: !res.nextPageToken || ids.length === 0 };
}

// ---------------------------------------------------------------------------
// Per-sender drill-down (fast: parallel metadata fetches)
// ---------------------------------------------------------------------------

/**
 * Samples up to senderScanCap messages in a category and groups them by
 * sender. Returns [{sender, email, count}] sorted by count desc.
 */
function scanSenders(id) {
  const q = queryFor_(id);
  const ids = [];
  let pageToken = null;

  while (ids.length < CONFIG.senderScanCap) {
    const res = Gmail.Users.Messages.list('me', {
      q: q, maxResults: Math.min(500, CONFIG.senderScanCap - ids.length),
      pageToken: pageToken || undefined
    });
    (res.messages || []).forEach(function (m) { ids.push(m.id); });
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }

  const froms = fetchFromHeaders_(ids);
  const groups = {};
  froms.forEach(function (from) {
    const p = parseFrom_(from);
    const key = p.email.toLowerCase();
    if (!groups[key]) groups[key] = { sender: p.name, email: p.email, count: 0 };
    groups[key].count++;
  });

  const senders = Object.keys(groups).map(function (k) { return groups[k]; });
  senders.sort(function (a, b) { return b.count - a.count; });
  return { senders: senders, sampled: ids.length, capped: !!pageToken };
}

/** Fetches the From header of many messages in parallel (100 at a time). */
function fetchFromHeaders_(ids) {
  const token = ScriptApp.getOAuthToken();
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const requests = ids.slice(i, i + 100).map(function (id) {
      return {
        url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/' + id +
          '?format=metadata&metadataHeaders=From&fields=payload/headers',
        headers: { Authorization: 'Bearer ' + token },
        muteHttpExceptions: true
      };
    });
    UrlFetchApp.fetchAll(requests).forEach(function (r) {
      if (r.getResponseCode() !== 200) return;
      const payload = JSON.parse(r.getContentText()).payload;
      const h = ((payload && payload.headers) || []).filter(function (x) { return x.name === 'From'; })[0];
      if (h) out.push(h.value);
    });
  }
  return out;
}

function parseFrom_(from) {
  const match = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  if (match) return { name: match[1].trim() || match[2], email: match[2].trim() };
  return { name: from.trim(), email: from.trim() };
}

// ---------------------------------------------------------------------------
// Verification codes — label and keep (non-destructive)
// ---------------------------------------------------------------------------

function labelCodes() {
  const label = GmailApp.getUserLabelByName(CONFIG.codesLabel) ||
    GmailApp.createLabel(CONFIG.codesLabel);

  let labeled = 0;
  const pageSize = 100;
  while (labeled < 1000) {
    const threads = GmailApp.search(codesQuery_() + ' -label:' + CONFIG.codesLabel, 0, pageSize);
    if (threads.length === 0) break;
    label.addToThreads(threads);
    labeled += threads.length;
    if (threads.length < pageSize) break;
  }
  return { labeled: labeled, label: CONFIG.codesLabel };
}

// ---------------------------------------------------------------------------
// Newsletter digest — field-relevant headlines first, AI summary optional
// ---------------------------------------------------------------------------

function buildDigestAndSend(senderFrom) {
  const sender = digestSenderByFrom_(senderFrom);
  const threads = GmailApp.search(queryFor_('digest:' + sender.from), 0, 100);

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

  if (items.length === 0) return { count: 0, sender: sender.name, from: sender.from };
  items.sort(function (a, b) { return a.date - b.date; });

  // Collect all headlines, split into field-relevant vs the rest.
  const keywordRe = jobKeywordRegex_();
  const relevant = [];
  const rest = [];
  const seen = {};
  items.forEach(function (item) {
    extractLinks_(item.html).forEach(function (l) {
      if (seen[l.text]) return;
      seen[l.text] = true;
      const m = l.text.match(keywordRe);
      const entry = { url: l.url, text: l.text, date: item.date, keyword: m ? m[0] : null };
      (m ? relevant : rest).push(entry);
    });
  });

  const aiSummary = summarizeWithClaude_(sender.name, items); // null without API key
  const html = buildDigestHtml_(sender.name, items, relevant, rest, aiSummary);

  const me = Session.getActiveUser().getEmail();
  const subject = '📰 ' + sender.name + ' digest — ' + relevant.length + ' items in your field, ' +
    items.length + ' emails covered';
  GmailApp.sendEmail(me, subject, 'Your digest is in the HTML version of this email.', {
    htmlBody: html, name: 'Gmail Cleaner'
  });

  return { count: items.length, sender: sender.name, from: sender.from, relevant: relevant.length };
}

function jobKeywordRegex_() {
  const escaped = CONFIG.jobKeywords.map(function (k) {
    return k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return new RegExp('(' + escaped.join('|') + ')', 'i');
}

function extractLinks_(html) {
  const links = [];
  const seen = {};
  const re = /<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const skip = /view (in|this).*browser|unsubscribe|privacy|manage.*preferences|sign up|advertis|contact us|feedback|read more|learn more|click here|twitter|facebook|linkedin|instagram|youtube/i;
  let m;
  while ((m = re.exec(html)) !== null) {
    const text = m[2].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length < 25 || text.length > 250) continue;
    if (skip.test(text)) continue;
    if (seen[text]) continue;
    seen[text] = true;
    links.push({ url: m[1], text: text });
  }
  return links;
}

function buildDigestHtml_(senderName, items, relevant, rest, aiSummary) {
  const tz = Session.getScriptTimeZone();
  let html = '<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;max-width:640px;margin:auto;color:#1e1e1e;line-height:1.5">';
  html += '<h1 style="font-size:22px;margin-bottom:2px">' + senderName + ' — monthly digest</h1>';
  html += '<p style="color:#77716a;font-size:13px;margin-top:0">' + items.length + ' emails, ' +
    Utilities.formatDate(items[0].date, tz, 'd MMM') + ' – ' +
    Utilities.formatDate(items[items.length - 1].date, tz, 'd MMM yyyy') + '</p>';

  if (aiSummary) {
    html += '<div style="background:#f0ebe1;border-radius:12px;padding:16px 18px;margin:16px 0">' +
      '<h2 style="font-size:16px;margin:0 0 8px">✨ Summary of the month</h2>' +
      '<div style="font-size:14px">' + aiSummary.replace(/\n/g, '<br>') + '</div></div>';
  }

  if (relevant.length) {
    html += '<div style="background:#e8f0ea;border-radius:12px;padding:16px 18px;margin:16px 0">' +
      '<h2 style="font-size:16px;margin:0 0 8px">🧫 In your field (' + relevant.length + ')</h2><ul style="margin:0;padding-left:18px">';
    relevant.forEach(function (l) {
      html += '<li style="margin-bottom:8px;font-size:14px"><a href="' + l.url + '" style="color:#1a5c33">' +
        escapeHtml_(l.text) + '</a> <span style="background:#cfe3d4;border-radius:8px;padding:1px 7px;font-size:11px;color:#1a5c33">' +
        escapeHtml_(l.keyword) + '</span></li>';
    });
    html += '</ul></div>';
  }

  html += '<h2 style="font-size:15px;color:#77716a">Everything else (' + rest.length + ')</h2><ul style="padding-left:18px">';
  rest.forEach(function (l) {
    html += '<li style="margin-bottom:5px;font-size:13px"><a href="' + l.url + '" style="color:#555">' +
      escapeHtml_(l.text) + '</a></li>';
  });
  html += '</ul>';

  html += '<p style="color:#a39d94;font-size:12px">Generated by Gmail Cleaner. ' +
    'The original emails are only deleted if you approve it in the app.</p></div>';
  return html;
}

function escapeHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// Optional: AI summary via the Claude API
// ---------------------------------------------------------------------------

/**
 * Summarizes the month with Claude if ANTHROPIC_API_KEY is set in
 * Project Settings → Script properties. Returns null otherwise.
 */
function summarizeWithClaude_(senderName, items) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return null;

  let corpus = '';
  const maxTotal = 150000;
  for (let i = 0; i < items.length && corpus.length < maxTotal; i++) {
    corpus += '=== ' + Utilities.formatDate(items[i].date, Session.getScriptTimeZone(), 'yyyy-MM-dd') +
      ' — ' + items[i].subject + ' ===\n' + items[i].plain.substring(0, 6000) + '\n\n';
  }

  const prompt =
    'Below is a month of "' + senderName + '" newsletter emails. The reader works in microbiology ' +
    'and biotech; their key topics are: ' + CONFIG.jobKeywords.join(', ') + '.\n\n' +
    'Write a digest with exactly two sections so they can delete the originals without losing anything:\n' +
    '1. RELEVANT TO YOUR WORK — every item touching their key topics, one short bullet each with the ' +
    'concrete finding (not just the headline).\n' +
    '2. WORTH KNOWING — only genuinely innovative or surprising science/tech news from the rest. ' +
    'Skip anything routine: policy chatter, events, job ads, opinion pieces.\n\n' +
    'Plain text only, no markdown symbols. Be concrete and specific in each bullet.\n\n' + corpus;

  try {
    const response = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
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
    return null;
  }
}
