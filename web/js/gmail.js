// Gmail, read-only, straight from the browser. Messages never pass through a server.
// Sign-in is in auth.js (full-page redirect); this module only reads mail with the token.
import { gmailQuery } from './parser.js';
import { pdfToText, LockedPdfError } from './pdftext.js';
import { getToken, clearToken } from './auth.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Gmail answers 403/429 "rate limit" when too many requests arrive at once; wait and retry.
async function api(path, attempt = 0) {
  const token = getToken();
  if (!token) throw new Error('Google sign-in expired. Connect again.');
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) { clearToken(); throw new Error('Google sign-in expired. Connect again.'); }
  if ((r.status === 403 || r.status === 429 || r.status >= 500) && attempt < 5) {
    const body = await r.text();
    if (r.status !== 403 || /rate|quota|concurrent|limit/i.test(body)) {
      await sleep(1000 * 2 ** attempt + Math.random() * 500);
      return api(path, attempt + 1);
    }
    throw new Error(`Gmail refused the request (${r.status}).`);
  }
  if (!r.ok) throw new Error(`Gmail returned ${r.status}. Try "Check Gmail again" in a minute.`);
  return r.json();
}

const b64 = (s) => s.replace(/-/g, '+').replace(/_/g, '/');
function decodeText(data) {
  const bin = atob(b64(data));
  return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function decodeBytes(data) {
  const bin = atob(b64(data));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,head').forEach((n) => n.remove());
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
  doc.querySelectorAll('p,div,tr,li,h1,h2,h3,h4,table').forEach((n) => n.append('\n'));
  doc.querySelectorAll('td,th').forEach((n) => n.append('  '));
  return (doc.body?.textContent || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

function walk(part, out) {
  if (part.parts) { part.parts.forEach((p) => walk(p, out)); return; }
  const mime = part.mimeType || '';
  if (part.filename) out.attachments.push({ filename: part.filename, mime, attachmentId: part.body?.attachmentId, data: part.body?.data });
  else if (mime === 'text/html' && part.body?.data) out.html = decodeText(part.body.data);
  else if (mime === 'text/plain' && part.body?.data) out.text = decodeText(part.body.data);
}

/**
 * Lists candidate messages and yields {id, from, subject, date, text, pdfs:[{name, bytes, locked}]}.
 * `skip` is a Set of message ids already read.
 */
export async function* scan({ days, skip, max = 400, onProgress }) {
  const q = gmailQuery(days);
  const ids = [];
  let pageToken = '';
  do {
    const r = await api(`/messages?maxResults=100&q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${pageToken}` : ''}`);
    (r.messages || []).forEach((m) => ids.push(m.id));
    pageToken = r.nextPageToken || '';
  } while (pageToken && ids.length < max);

  const todo = ids.slice(0, max).filter((id) => !skip.has(id));
  onProgress?.(0, todo.length);
  let done = 0;
  // Three at a time: faster than one by one, and gentle on Gmail's per-user limits.
  for (let i = 0; i < todo.length; i += 3) {
    const batch = await Promise.all(todo.slice(i, i + 3).map(fetchOne));
    for (const msg of batch) {
      yield msg;
      onProgress?.(++done, todo.length);
    }
  }
}

async function fetchOne(id) {
  const m = await api(`/messages/${id}?format=full`);
  const headers = Object.fromEntries((m.payload.headers || []).map((h) => [h.name.toLowerCase(), h.value]));
  const out = { html: null, text: null, attachments: [] };
  walk(m.payload, out);
  const pdfs = [];
  for (const a of out.attachments) {
    if (!/pdf/i.test(a.mime) && !/\.pdf$/i.test(a.filename)) continue;
    const data = a.data || (await api(`/messages/${id}/attachments/${a.attachmentId}`)).data;
    const bytes = decodeBytes(data);
    let text = '', locked = false;
    try { text = await pdfToText(bytes); } catch (e) { if (e instanceof LockedPdfError) locked = true; }
    pdfs.push({ name: a.filename, bytes, text, locked });
  }
  const body = out.html ? htmlToText(out.html) : out.text || m.snippet || '';
  return {
    id: `gmail:${id}`,
    gmailId: id,
    from: headers.from || '',
    subject: headers.subject || '',
    date: new Date(Number(m.internalDate)).toISOString().slice(0, 10),
    text: [body, ...pdfs.map((p) => p.text)].join('\n'),
    pdfs,
  };
}
