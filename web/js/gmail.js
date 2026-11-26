// Gmail, read-only, straight from the browser. Messages never pass through a server.
// Needs a Google OAuth "Web application" client ID whose authorised JavaScript origin
// is the site's address (see README "Connect Gmail").
import { gmailQuery } from './parser.js';
import { pdfToText, LockedPdfError } from './pdftext.js';

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
let token = null;
let tokenExpiry = 0;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not reach Google sign-in. Check your connection.'));
    document.head.appendChild(s);
  });
}

export async function signIn(clientId) {
  if (!clientId) throw new Error('Add a Google client ID in Settings first.');
  if (token && Date.now() < tokenExpiry) return token;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp) => {
        if (resp.error) return reject(new Error(resp.error_description || 'Google sign-in was cancelled.'));
        token = resp.access_token;
        tokenExpiry = Date.now() + (resp.expires_in - 60) * 1000;
        resolve(token);
      },
      error_callback: (e) => reject(new Error(e?.message || 'Google sign-in was closed before finishing.')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(token, () => {});
  token = null;
}

async function api(path) {
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) { token = null; throw new Error('Google sign-in expired. Connect again.'); }
  if (!r.ok) throw new Error(`Gmail returned ${r.status}.`);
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
  for (const id of todo) {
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
    yield {
      id: `gmail:${id}`,
      gmailId: id,
      from: headers.from || '',
      subject: headers.subject || '',
      date: new Date(Number(m.internalDate)).toISOString().slice(0, 10),
      text: [body, ...pdfs.map((p) => p.text)].join('\n'),
      pdfs,
    };
    onProgress?.(++done, todo.length);
  }
}
