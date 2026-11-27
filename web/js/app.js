import { readDocument } from './parser.js';
import { buildProducts, warrantyStatus, returnStatus, dueReminders, toICS, orderKeyOf } from './model.js';
import { loadState, saveState, resetState, files } from './store.js';
import { pdfToText, LockedPdfError } from './pdftext.js';
import { SAMPLES } from './samples.js';
import { getToken, startSignIn, takeRedirectResult } from './auth.js';

let state = loadState();
const VIEWS = ['overview', 'find', 'confirm', 'products', 'settings'];
const $ = (sel, root = document) => root.querySelector(sel);

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (iso) => { if (!iso) return '<span class="m">To confirm</span>'; const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const plainDate = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const money = (n) => (n == null ? 'To confirm' : '₹' + Math.round(n).toLocaleString('en-IN'));
const months = (n) => (n == null || n === '' ? 'To confirm' : Number(n) === 0 ? 'No warranty' : Number(n) % 12 === 0 ? `${n / 12} year${n / 12 > 1 ? 's' : ''}` : `${n} months`);
const WARRANTY_CHOICES = [3, 6, 12, 18, 24, 36, 60, 84, 120];
const clientId = () => state.settings.clientId || window.WV_CONFIG?.googleClientId || '';

function products() { return buildProducts(Object.values(state.docs), state.overrides); }
function persist(msg) {
  if (!saveState(state)) toast('This browser is out of storage space. Download a backup and clear old items.');
  else if (msg) toast(msg);
}
function setOverride(id, patch) { state.overrides[id] = { ...(state.overrides[id] || {}), ...patch }; }

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------------------------------------------------------------- routing
function current() { const h = location.hash.slice(1); return VIEWS.includes(h) ? h : 'overview'; }
function go(view) { if (location.hash.slice(1) === view) render(); else location.hash = view; }
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });

function fold(id, title, sub, right, body, openByDefault = true) {
  const open = state.folds[id] ?? openByDefault;
  return `<details class="fold" data-fold="${id}" ${open ? 'open' : ''}><summary><span>${title}${sub ? `<small>${sub}</small>` : ''}</span>${right || ''}</summary><div class="foldbody">${body}</div></details>`;
}
const pill = (label, tone = '') => `<span class="pill ${tone}">${esc(label)}</span>`;

// ---------------------------------------------------------------- render
function render() {
  const view = current();
  const list = products();
  const today = todayIso();
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.go === view));
  const toConfirm = list.filter((p) => !p.confirmed).length;
  $('#nav-confirm-count').textContent = toConfirm ? toConfirm : '';
  $('#topbar-status').textContent = state.settings.lastScan
    ? `Gmail last checked ${plainDate(state.settings.lastScan.slice(0, 10))}` : 'Not connected to Gmail';

  const focusId = document.activeElement?.id;
  $('#view').innerHTML = { overview: viewOverview, find: viewFind, confirm: viewConfirm, products: viewProducts, settings: viewSettings }[view](list, today);
  if (focusId) document.getElementById(focusId)?.focus();
  notifyDue(list, today);
}

// ----- overview
function viewOverview(list, today) {
  const confirmed = list.filter((p) => p.confirmed);
  const soon = confirmed.filter((p) => warrantyStatus(p, today).kind === 'soon');
  const returns = list.filter((p) => { const r = returnStatus(p, today); return r && r.left <= 7; });
  const toConfirm = list.length - confirmed.length;

  const deadlines = [];
  for (const p of list) {
    if (p.confirmed && p.warrantyEnd && p.warrantyEnd >= today) deadlines.push({ p, date: p.warrantyEnd, what: 'Warranty ends' });
    if (p.returnBy && p.returnBy >= today) deadlines.push({ p, date: p.returnBy, what: 'Return window closes' });
  }
  deadlines.sort((a, b) => a.date.localeCompare(b.date));
  const next = deadlines[0];
  const daysTo = (d) => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);

  const intro = `<div class="intro"><div><h1>Your warranties</h1><p class="sub">Every product you've bought, when its warranty ends and when its return window closes.</p></div>
    <div class="actions"><button class="btn light" data-go="find">Find bills</button><button class="btn" data-act="add-manual">Add a product</button></div></div>`;

  if (!list.length) {
    return intro + `<div class="notice"><strong>Let's find your first bills</strong>Connect Gmail and Warranty Vault looks for order, delivery and invoice emails from shops like Amazon, Flipkart and Croma. You can also add a PDF or photo of a bill, or try it with sample emails first.
      <div class="inlineactions"><button class="btn sm" data-go="find">Find bills</button><button class="btn light sm" data-act="load-samples">Try with sample emails</button></div></div>`;
  }

  const stats = `<div class="planstats">
    <div><span>Products tracked</span><b>${list.length}</b></div>
    <div><span>To confirm</span><b class="${toConfirm ? 'neutral' : ''}">${toConfirm}</b></div>
    <div><span>Warranties ending in 30 days</span><b class="${soon.length ? 'neutral' : ''}">${soon.length}</b></div>
    <div><span>Returns closing this week</span><b class="${returns.length ? 'negative' : ''}">${returns.length}</b></div></div>`;

  const nextLine = next
    ? `<div class="reqline" style="margin-top:16px"><span class="note" style="margin:0">Next date to know</span><b class="${daysTo(next.date) <= 7 ? 'negative' : daysTo(next.date) <= 30 ? 'neutral' : ''}">${plainDate(next.date)}</b><span class="note" style="margin:0">${esc(next.what)} for ${esc(next.p.name || 'a product')}, in ${daysTo(next.date)} day${daysTo(next.date) === 1 ? '' : 's'}.</span></div>`
    : `<div class="reqline" style="margin-top:16px"><span class="note" style="margin:0">Next date to know</span><b>To confirm</b><span class="note" style="margin:0">Confirm a warranty and its end date shows here.</span></div>`;

  const confirmNotice = toConfirm ? `<div class="nextstep"><span class="note">Next step</span>${toConfirm} product${toConfirm === 1 ? '' : 's'} found in your bills ${toConfirm === 1 ? 'needs' : 'need'} a warranty length. <a href="#confirm">Confirm warranties</a></div>` : '';

  const rows = deadlines.slice(0, 12).map(({ p, date, what }) => {
    const d = daysTo(date);
    const tone = what.startsWith('Return') ? (d <= 2 ? 'bad' : 'warn') : d <= 30 ? 'warn' : 'good';
    return `<div class="lrow"><span class="nm">${esc(p.name || 'Unnamed product')}<small>${esc(what)}${p.merchant ? ' · ' + esc(p.merchant) : ''}</small></span><span class="v">${fmtDate(date)}</span>${pill(d === 0 ? 'Today' : `In ${d} day${d === 1 ? '' : 's'}`, tone)}</div>`;
  }).join('');
  const upcoming = fold('ov-upcoming', 'Coming up', `${deadlines.length} date${deadlines.length === 1 ? '' : 's'} ahead`, '',
    deadlines.length ? `<div class="lrows one" style="--cols:minmax(0,1fr) 110px 110px"><div><div class="lrow h"><span>Product</span><span class="r">Date</span><span>When</span></div>${rows}</div></div>`
      : '<p class="empty">No dates yet. Confirm a warranty to see when it ends.</p>');

  return intro + stats + nextLine + confirmNotice + upcoming;
}

// ----- find bills
function viewFind() {
  const docs = Object.values(state.docs).filter((d) => !d.attachedTo);
  const purchases = docs.filter((d) => d.isPurchase);
  const id = clientId();
  const ls = state.settings.lastScan;

  const gmailBody = `
    <p class="note" style="margin-top:10px">Warranty Vault asks Google for read-only access, searches only for shop emails (orders, deliveries, invoices), and reads them in this browser. Nothing is copied to a server.</p>
    ${id ? '' : `<div class="notice" style="margin:8px 0 12px"><strong>One-time setup needed</strong>Gmail access needs a Google client ID for this site. <a href="#settings">Add it in Reminders &amp; settings</a>, then come back here.</div>`}
    <div class="lrows one" style="--cols:minmax(0,1fr) 170px"><div>
      <div class="lrow"><span class="nm">How far back to look</span><select id="scan-days" aria-label="How far back to look">
        ${[[90, 'Last 3 months'], [365, 'Last year'], [730, 'Last 2 years'], [1095, 'Last 3 years']].map(([v, l]) => `<option value="${v}" ${Number(state.settings.scanDays) === v ? 'selected' : ''}>${l}</option>`).join('')}
      </select></div></div></div>
    <div class="inlineactions"><button class="btn" data-act="scan" ${id ? '' : 'disabled'}>${ls ? 'Check Gmail again' : 'Connect Gmail and look for bills'}</button></div>
    <div class="progress-line" id="scan-progress">${ls ? `Last checked ${plainDate(ls.slice(0, 10))}. Only new emails are read next time.` : ''}</div>`;

  const uploadBody = `
    <label class="drop" id="drop" for="file-input">Add PDF bills or photos<small>Drop files here or choose them. PDFs are read in this browser; photos are kept so you can fill in the details.</small>
      <input type="file" id="file-input" accept="application/pdf,image/*" multiple></label>
    <div class="foldfoot"><span>No bill? Add the product by hand.</span><button class="btn light sm" data-act="add-manual">Add a product by hand</button></div>`;

  const hasSamples = docs.some((d) => d.source === 'sample');
  const sampleBody = `<p class="note" style="margin-top:10px">Eight made-up emails: an Amazon phone order with its invoice and delivery, a Flipkart AirPods order, a Croma AC invoice, a promotion and a cancelled order. See how they turn into products.</p>
    <div class="inlineactions" style="margin-bottom:6px">${hasSamples ? '<button class="btn light sm" data-act="remove-samples">Remove sample emails</button>' : '<button class="btn light sm" data-act="load-samples">Load sample emails</button>'}</div>`;

  const typeLabel = { order_confirmation: ['Order', ''], shipped: ['Shipped', ''], delivered: ['Delivered', 'good'], tax_invoice: ['Invoice', 'good'], warranty_card: ['Warranty card', 'good'], return_or_refund: ['Return', 'warn'], cancellation: ['Cancelled', 'warn'], not_a_purchase: ['Not a purchase', ''] };
  const docRows = docs.sort((a, b) => (b.received || '').localeCompare(a.received || '')).slice(0, 200).map((d) => {
    const [label, tone] = d.locked ? ['Locked PDF', 'warn'] : typeLabel[d.docType] || ['Bill', ''];
    return `<div class="lrow"><span class="nm">${esc(d.subject || d.fileName || 'Document')}<small>${esc(d.merchant || d.from || '')}${d.orderId ? ' · ' + esc(d.orderId) : ''}</small></span><span class="v m">${d.received ? plainDate(d.received) : ''}</span>${pill(label, tone)}<span class="acts">${d.locked ? `<button class="btn light sm" data-act="unlock" data-id="${esc(d.id)}">Unlock</button>` : ''}${billButton(d)}</span></div>`;
  }).join('');
  const found = fold('find-found', 'What was found', `${purchases.length} purchase email${purchases.length === 1 ? '' : 's'} and bills, ${docs.length - purchases.length} skipped`, '',
    docs.length ? `<div class="lrows one" style="--cols:minmax(0,1fr) 100px 110px 120px"><div><div class="lrow h"><span>Email or file</span><span class="r">Date</span><span>Read as</span><span></span></div>${docRows}</div></div>
      <div class="foldfoot"><span>Emails are matched by shop and order number, so an order, its invoice and its delivery become one product.</span><span class="inlineactions" style="margin:0">${state.settings.lastScan ? '<button class="btn light sm" data-act="reread">Read saved emails again</button><button class="btn light sm" data-act="rescan-all">Read all of Gmail again</button>' : ''}<a class="btn sm" href="#confirm">Confirm warranties</a></span></div>`
      : '<p class="empty">Nothing yet.</p>', docs.length > 0);

  return `<div class="intro"><div><h1>Find your bills</h1><p class="sub">Look through Gmail for order and invoice emails, or add bills yourself. Products found here go to Confirm, where you set each warranty.</p></div></div>
    ${fold('find-gmail', 'Gmail', 'orders, deliveries and invoices from shops', ls ? pill('Connected', 'good') : pill('Not connected'), gmailBody)}
    ${fold('find-upload', 'Add a bill', 'PDF or photo', '', uploadBody)}
    ${fold('find-samples', 'Try with sample emails', 'no Gmail needed', hasSamples ? pill('Loaded', 'good') : '', sampleBody, !docs.length || hasSamples)}
    ${found}`;
}

function billButton(d) {
  if (d.fileIds?.length) return `<button class="btn light sm" data-act="open-file" data-id="${esc(d.fileIds[0])}">Bill</button>`;
  if (d.gmailId) return `<a class="btn light sm" href="https://mail.google.com/mail/u/0/#all/${esc(d.gmailId)}" target="_blank" rel="noopener">Email</a>`;
  return '';
}
function productBill(p) {
  for (const id of p.docIds || []) { const d = state.docs[id]; if (d?.fileIds?.length) return billButton(d); }
  for (const id of p.docIds || []) { const d = state.docs[id]; if (d?.gmailId) return billButton(d); }
  return '';
}

// ----- confirm
function viewConfirm(list) {
  const todo = list.filter((p) => !p.confirmed).sort((a, b) => (b.purchaseDate || '').localeCompare(a.purchaseDate || ''));
  const intro = `<div class="intro"><div><h1>Confirm warranties</h1><p class="sub">Check each product and choose how long its warranty lasts. The warranty card or the product page says this; when the bill printed it, it's already picked.</p></div>
    ${todo.some((p) => p.printedWarrantyMonths) ? '<div class="actions"><button class="btn light" data-act="confirm-printed">Confirm all with a printed warranty</button></div>' : ''}</div>`;
  if (!todo.length) {
    return intro + `<div class="leftline ok"><span class="note" style="margin:0">To confirm</span><b class="positive">0</b><span class="note" style="margin:0">Every product has its warranty set. New bills you add will show up here.</span></div>
      <div class="inlineactions"><a class="btn light" href="#products">See my products</a><a class="btn light" href="#find">Find more bills</a></div>`;
  }
  const rows = todo.map((p, i) => {
    const doc = state.docs[p.docIds?.[0]];
    const placeholder = doc?.fileName ? `Product name (from ${doc.fileName})` : 'Product name';
    const sel = p.warrantyMonths ?? '';
    return `<div class="lrow" data-pid="${esc(p.id)}">
      <span class="nm cell"><input type="text" id="c-name-${i}" data-field="name" value="${esc(p.name || '')}" placeholder="${esc(placeholder)}" aria-label="Product name">
        <small>${esc([p.merchant, p.orderId, p.price != null ? money(p.price) : null].filter(Boolean).join(' · ') || 'Added by you')}${doc?.locked ? ' · locked PDF' : ''}</small></span>
      <span class="cell"><input type="date" id="c-date-${i}" data-field="purchaseDate" value="${esc(p.purchaseDate || '')}" aria-label="Purchase date"><small>${p.purchaseBasis ? 'From ' + esc(p.purchaseBasis) : 'Date on the bill'}</small></span>
      <span class="cell"><select id="c-w-${i}" data-field="warrantyMonths" aria-label="Warranty length">
          <option value="" ${sel === '' ? 'selected' : ''}>To confirm</option>
          ${WARRANTY_CHOICES.map((m) => `<option value="${m}" ${Number(sel) === m && sel !== '' ? 'selected' : ''}>${months(m)}</option>`).join('')}
          <option value="0" ${sel !== '' && Number(sel) === 0 ? 'selected' : ''}>No warranty</option>
        </select>${p.printedWarrantyMonths ? `<span class="hint">${pill('Bill says ' + months(p.printedWarrantyMonths), 'good')}</span>` : `<small>${p.category ? 'Check the ' + esc(p.category) + ' warranty card' : 'Check the warranty card'}</small>`}</span>
      <span class="cell"><input type="date" id="c-r-${i}" data-field="returnBy" value="${esc(p.returnBy || '')}" aria-label="Return by"><small>${p.returnBasis ? esc(p.returnBasis[0].toUpperCase() + p.returnBasis.slice(1)) : 'Optional'}</small></span>
      <span class="acts">${doc?.locked ? `<button class="btn light sm" data-act="unlock" data-id="${esc(doc.id)}">Unlock</button>` : productBill(p)}<button class="btn sm" data-act="confirm" data-id="${esc(p.id)}">Confirm</button><button class="x" data-act="ignore" data-id="${esc(p.id)}" aria-label="Not a product to track: ${esc(p.name || 'this item')}" title="Not a product to track">×</button></span>
    </div>`;
  }).join('');
  return intro + fold('confirm-list', 'Found in your bills', `${todo.length} to confirm`, pill('To confirm'),
    `<div class="lrows one confirm-rows" style="--cols:minmax(0,1fr) 128px 138px 128px 178px"><div>
      <div class="lrow h"><span>Product</span><span>Bought on</span><span>Warranty</span><span>Return by</span><span></span></div>${rows}</div></div>
     <div class="foldfoot"><span>Changes save as you type. × hides items you don't want to track, like groceries or clothes.</span><button class="btn light sm" data-act="add-manual">Add a product</button></div>`);
}

// ----- products
function viewProducts(list, today) {
  const confirmed = list.filter((p) => p.confirmed);
  const groups = { soon: [], covered: [], expired: [], none: [] };
  for (const p of confirmed) groups[warrantyStatus(p, today).kind]?.push(p);
  groups.soon.sort((a, b) => a.warrantyEnd.localeCompare(b.warrantyEnd));
  groups.covered.sort((a, b) => a.warrantyEnd.localeCompare(b.warrantyEnd));
  groups.expired.sort((a, b) => b.warrantyEnd.localeCompare(a.warrantyEnd));
  const openReturns = list.filter((p) => returnStatus(p, today)).sort((a, b) => a.returnBy.localeCompare(b.returnBy));

  const table = (items, mode) => {
    if (!items.length) return '<p class="empty">Nothing here.</p>';
    const half = items.length >= 6 && mode !== 'return';
    const head = `<div class="lrow h"><span>Product</span><span class="r hide-sm">Bought</span><span class="r">${mode === 'return' ? 'Return by' : 'Warranty ends'}</span><span class="hide-sm"></span></div>`;
    const row = (p) => {
      const st = mode === 'return' ? returnStatus(p, today) : warrantyStatus(p, today);
      return `<div class="lrow"><span class="nm">${esc(p.name || 'Unnamed product')}<small>${esc([p.merchant, months(p.warrantyMonths)].filter(Boolean).join(' · '))}</small></span>
        <span class="v m hide-sm">${fmtDate(p.purchaseDate)}</span>
        <span class="v">${mode === 'return' ? fmtDate(p.returnBy) : p.warrantyEnd ? fmtDate(p.warrantyEnd) : '<span class="m">No warranty</span>'}<small>${pill(st.label, st.tone)}</small></span>
        <span class="acts hide-sm">${productBill(p)}<button class="btn light sm" data-act="edit" data-id="${esc(p.id)}">Edit</button></span></div>`;
    };
    const cols = "--cols:minmax(0,1fr) 92px 128px 120px";
    if (!half) return `<div class="lrows one products-rows" style="${cols}"><div>${head}${items.map(row).join('')}</div></div>`;
    const mid = Math.ceil(items.length / 2);
    return `<div class="lrows products-rows" style="${cols}"><div>${head}${items.slice(0, mid).map(row).join('')}</div><div>${head}${items.slice(mid).map(row).join('')}</div></div>`;
  };

  const intro = `<div class="intro"><div><h1>My products</h1><p class="sub">Everything with a confirmed warranty, soonest first. Edit a product to change its dates.</p></div>
    <div class="actions"><button class="btn" data-act="add-manual">Add a product</button></div></div>`;
  if (!confirmed.length && !openReturns.length) {
    const n = list.length;
    return intro + `<div class="notice"><strong>No confirmed products yet</strong>${n ? `${n} product${n === 1 ? ' is' : 's are'} waiting for a warranty length.` : 'Find your bills first.'}<div class="inlineactions"><a class="btn sm" href="${n ? '#confirm' : '#find'}">${n ? 'Confirm warranties' : 'Find bills'}</a></div></div>`;
  }
  return intro
    + (openReturns.length ? fold('pr-returns', 'Return windows open', 'last day to send it back', pill(`${openReturns.length} open`, 'warn'), table(openReturns, 'return')) : '')
    + fold('pr-soon', 'Ending within 30 days', 'book any repairs now', groups.soon.length ? pill(`${groups.soon.length} ending`, 'warn') : pill('None'), table(groups.soon))
    + fold('pr-covered', 'Covered', 'warranty still running', pill(`${groups.covered.length}`, groups.covered.length ? 'good' : ''), table(groups.covered))
    + fold('pr-expired', 'Warranty ended', '', pill(`${groups.expired.length}`), table(groups.expired), false)
    + (groups.none.length ? fold('pr-none', 'No warranty', 'kept for the bill', pill(`${groups.none.length}`), table(groups.none), false) : '');
}

// ----- settings
function viewSettings(list) {
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const id = clientId();
  const origin = location.origin;
  const confirmedCount = list.filter((p) => p.confirmed && p.warrantyEnd).length;
  const remind = `
    <p class="note" style="margin-top:10px">Two ways to be reminded. The calendar file is the reliable one: your phone's calendar alerts you even when this site is closed.</p>
    <div class="lrows one" style="--cols:minmax(0,1fr) auto"><div>
      <div class="lrow"><span class="nm">Calendar reminders<small>30 and 7 days before each warranty ends; 2 days before and on the day a return window closes</small></span><button class="btn sm" data-act="ics" ${confirmedCount || list.some((p) => p.returnBy) ? '' : 'disabled'}>Download calendar file</button></div>
      <div class="lrow"><span class="nm">Browser notifications<small>${perm === 'unsupported' ? 'Not available in this browser' : perm === 'denied' ? 'Blocked in this browser’s site settings' : 'Shown when you open Warranty Vault and a date is close'}</small></span>
        <label class="checkline" style="margin:0"><input type="checkbox" id="notify-toggle" ${state.settings.notify && perm === 'granted' ? 'checked' : ''} ${perm === 'unsupported' || perm === 'denied' ? 'disabled' : ''}> On</label></div>
    </div></div>
    <p class="note" style="margin-top:10px">Open the calendar file on your phone or import it into Google Calendar or Apple Calendar. Download it again after you confirm new products.</p>`;

  const gmail = `
    <p class="note" style="margin-top:10px">Gmail sign-in needs a Google OAuth client ID that allows this site's address. It is public, not a password.</p>
    <div class="lrows one" style="--cols:minmax(0,1fr) minmax(0,2fr) auto"><div>
      <div class="lrow"><span class="nm">Google client ID</span><input type="text" id="client-id" value="${esc(state.settings.clientId)}" placeholder="${esc(window.WV_CONFIG?.googleClientId || '1234-abcd.apps.googleusercontent.com')}" aria-label="Google client ID"><button class="btn light sm" data-act="save-client">Save</button></div>
    </div></div>
    <ol class="steps">
      <li>Open console.cloud.google.com, create a project and turn on the <b>Gmail API</b>.</li>
      <li>OAuth consent screen: External, add the scope <code>gmail.readonly</code>, and add your Google account as a test user.</li>
      <li>Credentials → Create OAuth client ID → Web application. Under Authorised JavaScript origins add <code>${esc(origin)}</code>.</li>
      <li>Paste the client ID above and save.</li>
    </ol>
    <p class="kv">Using: ${id ? esc(id.slice(0, 18)) + '…' : 'none yet'}</p>`;

  const backup = `
    <div class="foldfoot" style="margin-top:12px"><span>A backup holds your products, dates and edits. Bill files stay in this browser.</span>
      <span class="inlineactions" style="margin:0"><button class="btn light sm" data-act="backup">Download backup</button>
      <label class="btn light sm" for="restore-input">Restore backup</label><input type="file" id="restore-input" accept="application/json" hidden></span></div>`;

  const danger = `<div class="foldfoot" style="margin-top:12px"><span>Removes every product, bill file and setting from this browser.</span>
    <span id="clear-area"><button class="btn danger sm" data-act="clear-ask">Clear everything</button></span></div>`;

  return `<div class="intro"><div><h1>Reminders and settings</h1><p class="sub">Choose how you're reminded, connect Gmail, and keep a backup.</p></div></div>
    ${fold('st-remind', 'Reminders', 'calendar and notifications', state.settings.notify ? pill('On', 'good') : '', remind)}
    ${fold('st-gmail', 'Gmail setup', 'one-time', id ? pill('Ready', 'good') : pill('To fill in'), gmail, !id)}
    ${fold('st-backup', 'Backup', '', '', backup, false)}
    ${fold('st-clear', 'Clear data', '', '', danger, false)}`;
}

// ---------------------------------------------------------------- notifications
function notifyDue(list, today) {
  if (!state.settings.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
  let changed = false;
  for (const r of dueReminders(list, today)) {
    if (state.sent[r.id]) continue;
    const when = r.left === 0 ? 'today' : `in ${r.left} day${r.left === 1 ? '' : 's'}`;
    const body = r.kind === 'warranty' ? `Warranty ends ${when} (${plainDate(r.deadline)}). Book any repair before then.` : `Return window closes ${when} (${plainDate(r.deadline)}).`;
    try { new Notification(r.name || 'Warranty Vault', { body, tag: r.id }); } catch { /* some mobile browsers need a service worker */ }
    state.sent[r.id] = today;
    changed = true;
  }
  if (changed) saveState(state);
}

// ---------------------------------------------------------------- actions
function download(name, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const actions = {
  'load-samples'() {
    for (const s of SAMPLES) state.docs[s.id] = { ...readDocument(s), source: 'sample' };
    const n = products().filter((p) => !p.confirmed).length;
    persist(`Loaded ${SAMPLES.length} sample emails. ${n} product${n === 1 ? ' is' : 's are'} waiting to be confirmed.`);
    go('confirm');
  },
  'remove-samples'() {
    const sampleKeys = new Set(Object.values(state.docs).filter((d) => d.source === 'sample').map((d) => orderKeyOf(d) + '/'));
    for (const id of Object.keys(state.docs)) if (state.docs[id].source === 'sample') delete state.docs[id];
    for (const id of Object.keys(state.overrides)) if ([...sampleKeys].some((k) => id.startsWith(k))) delete state.overrides[id];
    persist('Sample emails removed.');
    render();
  },
  async scan(btn) {
    const progress = $('#scan-progress');
    state.settings.scanDays = Number($('#scan-days')?.value || state.settings.scanDays);
    if (!getToken()) {
      // Full-page sign-in: Google sends the person back here and the scan starts on its own.
      saveState(state);
      progress.textContent = 'Opening Google sign-in…';
      try { startSignIn(clientId()); } catch (e) { toast(e.message); }
      return;
    }
    const { scan } = await import('./gmail.js');
    if (btn) btn.disabled = true;
    try {
      progress.textContent = 'Searching Gmail…';
      const skip = new Set(Object.values(state.docs).map((d) => d.gmailId).filter(Boolean));
      let found = 0, read = 0;
      for await (const msg of scan({ days: state.settings.scanDays, skip, onProgress: (d, t) => { progress.textContent = t ? `Reading ${d} of ${t} emails… ${found} purchase${found === 1 ? '' : 's'} so far` : 'No new shop emails since last time.'; } })) {
        read++;
        // Keep the email text in this browser so it can be read again later without Gmail.
        await files.put({ id: `${msg.id}:text`, name: 'email.json', type: 'application/json', docId: msg.id,
          blob: new Blob([JSON.stringify({ from: msg.from, subject: msg.subject, date: msg.date, text: msg.text })], { type: 'application/json' }) });
        const doc = readDocument(msg);
        const rec = { ...doc, gmailId: msg.gmailId, fileIds: [] };
        if (doc.isPurchase) {
          found++;
          for (const [i, pdf] of msg.pdfs.entries()) {
            const fid = `${msg.id}:${i}`;
            await files.put({ id: fid, name: pdf.name, type: 'application/pdf', blob: new Blob([pdf.bytes], { type: 'application/pdf' }), docId: msg.id });
            rec.fileIds.push(fid);
            if (pdf.locked) rec.locked = true;
          }
        } else {
          delete rec.items;
        }
        state.docs[msg.id] = rec;
        if (read % 10 === 0) saveState(state);
      }
      state.settings.lastScan = new Date().toISOString();
      persist(found ? `Found ${found} purchase email${found === 1 ? '' : 's'}. Confirm the warranties next.` : 'No new purchases found.');
      render();
    } catch (e) {
      progress.textContent = e.message;
      toast(e.message);
      saveState(state);
    } finally {
      if (btn) btn.disabled = false;
    }
  },
  // Re-run the rules on emails already saved in this browser (after the rules improve).
  async reread() {
    let n = 0;
    for (const d of Object.values(state.docs)) {
      if (!d.gmailId) continue;
      const rec = await files.get(`${d.id}:text`);
      if (!rec) continue;
      const msg = JSON.parse(await rec.blob.text());
      const doc = readDocument({ id: d.id, ...msg });
      state.docs[d.id] = { ...doc, gmailId: d.gmailId, fileIds: d.fileIds || [], locked: d.locked };
      if (!doc.isPurchase) delete state.docs[d.id].items;
      n++;
    }
    persist(n ? `Read ${n} saved emails again.` : 'No saved emails to read again. Use "Read all of Gmail again".');
    render();
  },
  // Forget what was read from Gmail (your confirmations stay) and read it all again.
  'rescan-all'(btn) {
    for (const id of Object.keys(state.docs)) if (state.docs[id].gmailId) delete state.docs[id];
    state.settings.lastScan = null;
    saveState(state);
    render();
    actions.scan($('[data-act="scan"]') || btn);
  },
  confirm(btn) {
    const id = btn.dataset.id;
    const p = products().find((x) => x.id === id);
    if (!p) return;
    if (!p.name) return toast('Please add the product name first.');
    if (!p.purchaseDate) return toast('Please add the date you bought it. It is on the bill.');
    if (p.warrantyMonths === null || p.warrantyMonths === undefined || p.warrantyMonths === '') return toast('Please choose a warranty length, or No warranty.');
    setOverride(id, { confirmed: true, name: p.name, purchaseDate: p.purchaseDate, warrantyMonths: Number(p.warrantyMonths) });
    persist(`Saved ${p.name}.`);
    render();
  },
  'confirm-printed'() {
    let n = 0;
    for (const p of products()) {
      if (!p.confirmed && p.printedWarrantyMonths && p.name && p.purchaseDate) {
        setOverride(p.id, { confirmed: true, name: p.name, purchaseDate: p.purchaseDate, warrantyMonths: Number(p.warrantyMonths ?? p.printedWarrantyMonths) });
        n++;
      }
    }
    persist(n ? `Confirmed ${n} product${n === 1 ? '' : 's'} using the warranty printed on the bill.` : 'Nothing to confirm: products need a name and a purchase date first.');
    render();
  },
  ignore(btn) {
    const p = products().find((x) => x.id === btn.dataset.id);
    setOverride(btn.dataset.id, { ignored: true });
    persist(`Hidden ${p?.name || 'item'}. It won't come back on the next Gmail check.`);
    render();
  },
  'add-manual'() { openEditor(null); },
  edit(btn) { openEditor(btn.dataset.id); },
  async 'open-file'(btn) {
    const rec = await files.get(btn.dataset.id);
    if (!rec) return toast('That file is no longer in this browser.');
    window.open(URL.createObjectURL(rec.blob), '_blank', 'noopener');
  },
  async unlock(btn) {
    const doc = state.docs[btn.dataset.id];
    const rec = doc?.fileIds?.[0] && (await files.get(doc.fileIds[0]));
    if (!rec) return toast('That file is no longer in this browser.');
    const text = await askPassword(rec);
    if (text == null) return;
    const parsed = readDocument({ id: doc.id, from: doc.from, subject: doc.subject, date: doc.received, text, source: doc.source });
    state.docs[doc.id] = { ...doc, ...uploadDefaults(parsed), locked: false, fileIds: doc.fileIds, gmailId: doc.gmailId, fileName: doc.fileName };
    persist('Unlocked and read the bill.');
    render();
  },
  ics() {
    download('warranty-reminders.ics', 'text/calendar', toICS(products()));
    toast('Calendar file downloaded. Open it to add the reminders.');
  },
  'save-client'() {
    state.settings.clientId = $('#client-id').value.trim();
    persist(state.settings.clientId ? 'Client ID saved. You can connect Gmail now.' : 'Client ID cleared.');
    render();
  },
  backup() {
    download(`warranty-vault-backup-${todayIso()}.json`, 'application/json', JSON.stringify({ app: 'warranty-vault', v: 1, docs: state.docs, overrides: state.overrides, settings: { ...state.settings, lastScan: state.settings.lastScan } }, null, 1));
    toast('Backup downloaded.');
  },
  'clear-ask'() {
    $('#clear-area').innerHTML = '<span class="danger-confirm">This can\'t be undone. <button class="btn danger sm" data-act="clear-yes">Yes, clear everything</button><button class="btn light sm" data-act="clear-no">Keep my data</button></span>';
  },
  'clear-no'() { render(); },
  async 'clear-yes'() {
    state = resetState();
    try { await files.clear(); } catch { /* ignore */ }
    persist('Everything was cleared from this browser.');
    go('overview');
  },
};

// Uploaded files are always kept, even when the rules find little: the person chose them.
function uploadDefaults(parsed) {
  return { ...parsed, isPurchase: true, docType: parsed.docType === 'not_a_purchase' || !parsed.docType ? 'tax_invoice' : parsed.docType };
}

async function addFiles(fileList) {
  let added = 0, locked = 0;
  for (const file of fileList) {
    const id = `upload:${file.name}:${file.size}:${file.lastModified}`;
    if (state.docs[id]) continue;
    const fid = `${id}:0`;
    await files.put({ id: fid, name: file.name, type: file.type, blob: file, docId: id });
    const base = { id, source: 'upload', from: '', subject: file.name, date: todayIso() };
    let rec;
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      try {
        const text = await pdfToText(new Uint8Array(await file.arrayBuffer()));
        rec = uploadDefaults(readDocument({ ...base, text }));
      } catch (e) {
        if (!(e instanceof LockedPdfError)) { toast(`Couldn't read ${file.name}: ${e.message}`); }
        rec = uploadDefaults(readDocument({ ...base, text: '' }));
        if (e instanceof LockedPdfError) { rec.locked = true; locked++; }
      }
    } else {
      rec = uploadDefaults(readDocument({ ...base, text: '' }));
    }
    state.docs[id] = { ...rec, fileIds: [fid], fileName: file.name, received: todayIso() };
    added++;
  }
  persist(added ? `Added ${added} bill${added === 1 ? '' : 's'}${locked ? `; ${locked} need${locked === 1 ? 's' : ''} a password (Unlock)` : ''}. Check the details in Confirm.` : 'Those files were already added.');
  if (added) go('confirm');
}

// ---------------------------------------------------------------- modals
function modal(html, onMount) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modalback"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  root.querySelector('.modalback').addEventListener('mousedown', (e) => { if (e.target.classList.contains('modalback')) close(); });
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  onMount?.(root, close);
  root.querySelector('input,select,button:not(.close)')?.focus();
}

function askPassword(rec) {
  return new Promise((resolve) => {
    let settled = false;
    modal(`<header class="row"><h2 style="margin:0">Unlock this bill</h2><button class="close" data-close aria-label="Close">×</button></header>
      <div class="body"><p class="note">${esc(rec.name)} is password-protected. Shops often use your phone number, date of birth (DDMMYYYY) or the first letters of your name. The password is used once here and not saved.</p>
      <div class="field"><label for="pdf-pass">PDF password</label><input type="text" id="pdf-pass" autocomplete="off"></div></div>
      <footer><span class="form-error" id="pass-err"></span><button class="btn light" data-close>Cancel</button><button class="btn" id="pass-go">Unlock</button></footer>`,
    (root, close) => {
      const go = async () => {
        try {
          const text = await pdfToText(new Uint8Array(await rec.blob.arrayBuffer()), $('#pdf-pass', root).value);
          settled = true; close(); resolve(text);
        } catch (e) {
          $('#pass-err', root).textContent = e instanceof LockedPdfError ? 'That password did not open it. Please try another.' : e.message;
        }
      };
      $('#pass-go', root).addEventListener('click', go);
      $('#pdf-pass', root).addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { if (!settled) resolve(null); }));
    });
  });
}

function openEditor(id) {
  const p = id ? products().find((x) => x.id === id) : null;
  const isNew = !p;
  const v = p || { name: '', merchant: '', purchaseDate: todayIso(), warrantyMonths: 12, returnBy: '', price: null };
  modal(`<header class="row"><h2 style="margin:0">${isNew ? 'Add a product' : 'Edit product'}</h2><button class="close" data-close aria-label="Close">×</button></header>
    <div class="body"><div class="formgrid">
      <div class="field full"><label for="e-name">Product</label><input type="text" id="e-name" value="${esc(v.name || '')}" placeholder="e.g. LG 1.5 ton split AC"></div>
      <div class="field"><label for="e-shop">Bought from</label><input type="text" id="e-shop" value="${esc(v.merchant || '')}" placeholder="e.g. Croma"></div>
      <div class="field"><label for="e-price">Price ₹</label><input type="text" inputmode="decimal" id="e-price" value="${v.price != null ? Math.round(v.price).toLocaleString('en-IN') : ''}" placeholder="Optional"></div>
      <div class="field"><label for="e-date">Bought on</label><input type="date" id="e-date" value="${esc(v.purchaseDate || '')}"><small>The date on the bill.</small></div>
      <div class="field"><label for="e-w">Warranty</label><select id="e-w">${WARRANTY_CHOICES.map((m) => `<option value="${m}" ${Number(v.warrantyMonths) === m ? 'selected' : ''}>${months(m)}</option>`).join('')}<option value="0" ${v.warrantyMonths != null && Number(v.warrantyMonths) === 0 ? 'selected' : ''}>No warranty</option></select><small>From the warranty card.</small></div>
      <div class="field"><label for="e-r">Return by</label><input type="date" id="e-r" value="${esc(v.returnBy || '')}"><small>Optional.</small></div>
      ${isNew ? '<div class="field"><label for="e-file">Bill (PDF or photo)</label><input type="file" id="e-file" accept="application/pdf,image/*"><small>Optional. Kept in this browser.</small></div>' : ''}
    </div></div>
    <footer><span class="form-error" id="e-err"></span>${isNew ? '' : '<span id="e-remove"><button class="btn danger" data-act-local="remove">Remove</button></span>'}<button class="btn light" data-close>Cancel</button><button class="btn" id="e-save">${isNew ? 'Add product' : 'Save'}</button></footer>`,
  (root, close) => {
    root.querySelector('[data-act-local="remove"]')?.addEventListener('click', () => {
      $('#e-remove', root).innerHTML = '<button class="btn danger" id="e-remove-yes">Yes, remove it</button>';
      $('#e-remove-yes', root).addEventListener('click', () => { setOverride(p.id, { ignored: true }); persist(`Removed ${p.name}.`); close(); render(); });
    });
    $('#e-save', root).addEventListener('click', async () => {
      const name = $('#e-name', root).value.trim();
      const purchaseDate = $('#e-date', root).value;
      const priceRaw = $('#e-price', root).value.replace(/[₹,\s]/g, '');
      const price = priceRaw ? Number(priceRaw) : null;
      if (!name) return ($('#e-err', root).textContent = 'Please add the product name.');
      if (!purchaseDate) return ($('#e-err', root).textContent = 'Please add the date you bought it.');
      if (priceRaw && !(price >= 0)) return ($('#e-err', root).textContent = 'Please enter the price as a number, like 46,490.');
      const patch = { name, merchant: $('#e-shop', root).value.trim() || null, price, purchaseDate, warrantyMonths: Number($('#e-w', root).value), returnBy: $('#e-r', root).value || null, confirmed: true };
      if (isNew) {
        const nid = `manual:${Date.now().toString(36)}`;
        const file = $('#e-file', root).files[0];
        const docIds = [];
        if (file) {
          const docId = `upload:${file.name}:${file.size}:${file.lastModified}`;
          await files.put({ id: `${docId}:0`, name: file.name, type: file.type, blob: file, docId });
          state.docs[docId] = { id: docId, source: 'upload', isPurchase: false, docType: 'not_a_purchase', subject: file.name, fileName: file.name, received: todayIso(), fileIds: [`${docId}:0`], attachedTo: nid };
          docIds.push(docId);
        }
        state.overrides[nid] = { ...patch, manual: true, docIds };
      } else setOverride(p.id, patch);
      persist(isNew ? `Added ${name}.` : `Saved ${name}.`);
      close();
      render();
    });
  });
}

// ---------------------------------------------------------------- events
document.addEventListener('click', (e) => {
  const goBtn = e.target.closest('[data-go]');
  if (goBtn) { e.preventDefault(); go(goBtn.dataset.go); return; }
  const actBtn = e.target.closest('[data-act]');
  if (actBtn && actions[actBtn.dataset.act]) { e.preventDefault(); actions[actBtn.dataset.act](actBtn); }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.field) {
    const pid = el.closest('[data-pid]')?.dataset.pid;
    if (!pid) return;
    const val = el.dataset.field === 'warrantyMonths' ? (el.value === '' ? null : Number(el.value)) : el.value || null;
    setOverride(pid, { [el.dataset.field]: val });
    persist();
    if (el.dataset.field !== 'name') render();
    return;
  }
  if (el.id === 'file-input') { addFiles([...el.files]); el.value = ''; }
  if (el.id === 'notify-toggle') {
    if (el.checked) {
      Notification.requestPermission().then((perm) => {
        state.settings.notify = perm === 'granted';
        persist(perm === 'granted' ? 'Notifications on.' : 'Notifications are blocked in this browser.');
        render();
      });
    } else { state.settings.notify = false; persist('Notifications off.'); render(); }
  }
  if (el.id === 'restore-input' && el.files[0]) {
    el.files[0].text().then((txt) => {
      try {
        const data = JSON.parse(txt);
        if (data.app !== 'warranty-vault' || typeof data.docs !== 'object') throw new Error();
        state.docs = data.docs; state.overrides = data.overrides || {}; state.settings = { ...state.settings, ...(data.settings || {}) };
        persist('Backup restored.');
        render();
      } catch { toast('That file is not a Warranty Vault backup.'); }
    });
  }
  if (el.id === 'scan-days') { state.settings.scanDays = Number(el.value); persist(); }
});

// Remember which folds are open.
document.addEventListener('toggle', (e) => {
  const f = e.target.closest?.('details[data-fold]');
  if (f && e.target === f && (state.folds[f.dataset.fold] ?? null) !== f.open) { state.folds[f.dataset.fold] = f.open; saveState(state); }
}, true);

// Drag and drop onto the drop zone.
document.addEventListener('dragover', (e) => { const d = e.target.closest?.('#drop'); if (d) { e.preventDefault(); d.classList.add('over'); } });
document.addEventListener('dragleave', (e) => { e.target.closest?.('#drop')?.classList.remove('over'); });
document.addEventListener('drop', (e) => { const d = e.target.closest?.('#drop'); if (d) { e.preventDefault(); d.classList.remove('over'); addFiles([...e.dataTransfer.files]); } });

// Coming back from Google sign-in: keep the token and start reading straight away.
const signInResult = takeRedirectResult();
render();
if (signInResult?.ok) actions.scan($('[data-act="scan"]'));
else if (signInResult) { toast(signInResult.error); const p = $('#scan-progress'); if (p) p.textContent = signInResult.error; }
