// Turns parsed documents + the user's edits into the product list. Pure functions only.
import { MERCHANTS, addDays, daysBetween, itemKey, warrantyEnd } from './parser.js';

const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function orderKeyOf(d) {
  if (d.orderId) return `${norm(d.merchant)}:${norm(d.orderId)}`;
  if (d.invoiceNumber) return `${norm(d.merchant)}:inv:${norm(d.invoiceNumber)}`;
  return `doc:${d.id}`; // stands alone until the user links it
}

// Group the 3-5 emails of one purchase into one order.
export function buildOrders(docs) {
  const orders = new Map();
  const sorted = [...docs].filter((d) => d.isPurchase).sort((a, b) => (a.received || '').localeCompare(b.received || ''));
  for (const d of sorted) {
    let key = orderKeyOf(d);
    // Emails without an order number (many Amazon delivery emails) join an earlier order
    // from the same shop that has the same product.
    if (key.startsWith('doc:') && d.merchant && d.items.length) {
      const k = itemKey(d.items[0].name).slice(0, 16);
      const match = [...orders.values()].reverse().find((o) => o.merchant === d.merchant && o.items.some((i) => { const ik = itemKey(i.name); return ik.startsWith(k) || k.startsWith(ik.slice(0, 16)); }));
      if (match) key = match.key;
    }
    const o = orders.get(key) || { key, merchant: null, orderId: null, invoiceNumber: null, orderDate: null, invoiceDate: null, deliveryDate: null, status: 'ordered', items: [], returned: new Set(), docIds: [], warrantyMonths: null, returnBy: null, confidence: 1 };
    orders.set(key, o);
    o.docIds.push(d.id);
    if (d.docType === 'tax_invoice' || d.source === 'upload') o.hasBill = true;
    o.merchant ||= d.merchant;
    o.orderId ||= d.orderId;
    o.invoiceNumber ||= d.invoiceNumber;
    o.confidence = Math.min(o.confidence, d.confidence);
    if (d.orderDate && (!o.orderDate || d.orderDate < o.orderDate)) o.orderDate = d.orderDate;
    if (d.invoiceDate && !o.invoiceDate) o.invoiceDate = d.invoiceDate;
    if (d.deliveryDate && (!o.deliveryDate || d.deliveryDate > o.deliveryDate)) o.deliveryDate = d.deliveryDate;
    if (d.warrantyMonths && !d.items.length && !o.warrantyMonths) o.warrantyMonths = d.warrantyMonths; // e.g. a warranty card with no item lines
    if (d.returnBy) o.returnBy = d.returnBy;

    if (d.docType === 'cancellation' || d.docType === 'return_or_refund') {
      // Returned/cancelled items are matched by name prefix: shop emails cut names at different lengths.
      const gone = d.items.length ? o.items.filter((i) => d.items.some((x) => sameItem(x.name, i.name))) : o.items;
      gone.forEach((i) => o.returned.add(itemKey(i.name)));
      if (!d.items.length && !o.items.length) d.items.forEach((i) => o.returned.add(itemKey(i.name)));
      if (!d.items.length || (o.items.length && o.items.every((i) => o.returned.has(itemKey(i.name))))) {
        o.status = d.docType === 'cancellation' ? 'cancelled' : 'returned';
      }
      continue;
    }
    for (const it of d.items) {
      const k = itemKey(it.name);
      const dup = o.items.find((x) => { const xk = itemKey(x.name); return xk.startsWith(k.slice(0, 16)) || k.startsWith(xk.slice(0, 16)); });
      if (dup) {
        if (dup.price == null) dup.price = it.price;
        if (it.name.length > dup.name.length) dup.name = it.name;
        dup.category ||= it.category;
        if (dup.warrantyMonths == null && it.warrantyMonths != null) dup.warrantyMonths = it.warrantyMonths;
      } else o.items.push({ ...it });
    }
    const rank = { ordered: 0, shipped: 1, delivered: 2 };
    const next = d.docType === 'delivered' ? 'delivered' : d.docType === 'shipped' ? 'shipped' : null;
    if (next && rank[next] > (rank[o.status] ?? 3)) o.status = next;
  }
  return mergeSplitShipments([...orders.values()]);
}

// Amazon gives each shipment of a cart its own order number, so the "Ordered:" email and the
// "Shipped"/"Delivered" emails for the same product carry different numbers. An order that only
// has its confirmation joins the nearest later shipment of the same product from the same shop.
function mergeSplitShipments(list) {
  const firstDate = (o) => o.orderDate || o.invoiceDate || o.deliveryDate || '';
  const absorbed = new Set();
  for (const o of list) {
    if (o.status !== 'ordered' || !o.items.length || !o.merchant) continue;
    const start = firstDate(o);
    const target = list
      .filter((x) => x !== o && !absorbed.has(x) && x.merchant === o.merchant && x.status !== 'ordered')
      .filter((x) => { const d = firstDate(x); return start && d && d >= start && daysBetween(start, d) <= 21; })
      .filter((x) => x.items.some((xi) => o.items.some((oi) => sameItem(xi.name, oi.name))))
      .sort((a, b) => firstDate(a).localeCompare(firstDate(b)))[0];
    if (!target) continue;
    target.orderDate = !target.orderDate || o.orderDate < target.orderDate ? o.orderDate : target.orderDate;
    target.docIds.push(...o.docIds);
    for (const it of o.items) {
      const dup = target.items.find((x) => sameItem(x.name, it.name));
      if (dup) { if (it.name.length > dup.name.length) dup.name = it.name; if (dup.price == null) dup.price = it.price; }
    }
    absorbed.add(o);
  }
  return list.filter((o) => !absorbed.has(o));
}

function sameItem(a, b) {
  const ka = itemKey(a), kb = itemKey(b);
  return ka.startsWith(kb.slice(0, 16)) || kb.startsWith(ka.slice(0, 16));
}

export function purchaseDateOf(o) {
  if (o.invoiceDate) return [o.invoiceDate, 'invoice date'];
  if (o.deliveryDate) return [o.deliveryDate, 'delivery date'];
  if (o.orderDate) return [o.orderDate, 'order date'];
  return [null, null];
}

function typicalReturnBy(o) {
  if (!o.deliveryDate) return null;
  const m = MERCHANTS.find((x) => x.name === o.merchant);
  return m ? addDays(o.deliveryDate, m.returnDays) : null;
}

/**
 * Products = order items (from documents) + manual products, with the user's edits on top.
 * overrides[productId] = { name, purchaseDate, warrantyMonths, returnBy, confirmed, ignored, manual, ... }
 */
export function buildProducts(docs, overrides = {}) {
  const products = [];
  for (const o of buildOrders(docs)) {
    if (o.status === 'cancelled' || o.status === 'returned') continue;
    // An order whose emails never named a product is only worth listing when there is a bill to look at.
    if (!o.items.length && !o.hasBill) continue;
    const items = o.items.length ? o.items : [{ name: null, price: null, category: null }];
    const [pDate, basis] = purchaseDateOf(o);
    const printedReturn = o.returnBy;
    for (const it of items) {
      if (it.name && o.returned.has(itemKey(it.name))) continue;
      const id = `${o.key}/${it.name ? itemKey(it.name) : 'item'}`;
      const ov = overrides[id] || {};
      if (ov.ignored) continue;
      products.push(finish({
        id,
        name: it.name,
        category: it.category,
        price: it.price,
        merchant: o.merchant,
        orderId: o.orderId || o.invoiceNumber,
        purchaseDate: pDate,
        purchaseBasis: basis,
        deliveryDate: o.deliveryDate,
        printedWarrantyMonths: it.warrantyMonths !== undefined && it.warrantyMonths !== null ? it.warrantyMonths : o.warrantyMonths,
        warrantyMonths: it.warrantyMonths ?? o.warrantyMonths, // suggestion; only counts once confirmed
        returnBy: printedReturn || typicalReturnBy(o),
        returnBasis: printedReturn ? 'printed on the email' : typicalReturnBy(o) ? `typical for ${o.merchant}` : null,
        docIds: o.docIds,
        confidence: o.confidence,
        confirmed: false,
      }, ov));
    }
  }
  for (const [id, ov] of Object.entries(overrides)) {
    if (ov.manual && !ov.ignored) products.push(finish({ id, docIds: ov.docIds || [], confidence: 1, confirmed: false, purchaseBasis: 'entered by you' }, ov));
  }
  return products;
}

function finish(p, ov) {
  const merged = { ...p, ...Object.fromEntries(Object.entries(ov).filter(([, v]) => v !== undefined)) };
  if ('returnBy' in ov && ov.returnBy !== p.returnBy) merged.returnBasis = ov.returnBy ? 'entered by you' : null;
  merged.warrantyEnd = merged.confirmed && merged.purchaseDate && merged.warrantyMonths
    ? warrantyEnd(merged.purchaseDate, Number(merged.warrantyMonths)) : null;
  return merged;
}

// ---------------------------------------------------------------- status + reminders
export function warrantyStatus(p, today) {
  if (!p.confirmed) return { kind: 'confirm', label: 'To confirm', tone: '' };
  if (!p.warrantyEnd) return { kind: 'none', label: 'No warranty', tone: '' };
  const left = daysBetween(today, p.warrantyEnd);
  if (left < 0) return { kind: 'expired', label: 'Warranty ended', tone: '', left };
  if (left <= 30) return { kind: 'soon', label: left === 0 ? 'Ends today' : `Ends in ${left} day${left === 1 ? '' : 's'}`, tone: 'warn', left };
  return { kind: 'covered', label: 'Covered', tone: 'good', left };
}

export function returnStatus(p, today) {
  if (!p.returnBy) return null;
  const left = daysBetween(today, p.returnBy);
  if (left < 0) return null;
  return { left, label: left === 0 ? 'Return closes today' : `Return closes in ${left} day${left === 1 ? '' : 's'}`, tone: left <= 2 ? 'bad' : 'warn' };
}

export const WARRANTY_OFFSETS = [30, 7];
export const RETURN_OFFSETS = [2, 0];

// Reminders that should have fired by `today` and whose deadline hasn't passed.
// Only the nearest offset fires on catch-up, so a late check never sends 30d and 7d together.
export function dueReminders(products, today) {
  const out = [];
  const add = (p, kind, deadline, offsets) => {
    const left = daysBetween(today, deadline);
    if (left < 0) return;
    const due = offsets.filter((o) => left <= o);
    if (due.length) out.push({ id: `${p.id}|${kind}|${Math.min(...due)}`, productId: p.id, name: p.name, kind, deadline, left });
  };
  for (const p of products) {
    if (p.confirmed && p.warrantyEnd) add(p, 'warranty', p.warrantyEnd, WARRANTY_OFFSETS);
    if (p.returnBy) add(p, 'return', p.returnBy, RETURN_OFFSETS);
  }
  return out;
}

// ---------------------------------------------------------------- calendar export
function icsEscape(s) { return String(s).replace(/[\\;,]/g, (c) => '\\' + c).replace(/\n/g, '\\n'); }
function icsDate(isoDate) { return isoDate.replace(/-/g, ''); }

export function toICS(products, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Warranty Vault//EN', 'CALSCALE:GREGORIAN'];
  const event = (uid, date, summary, desc, alarms) => {
    lines.push('BEGIN:VEVENT', `UID:${uid}@warranty-vault`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${icsDate(date)}`,
      `DTEND;VALUE=DATE:${icsDate(addDays(date, 1))}`, `SUMMARY:${icsEscape(summary)}`, `DESCRIPTION:${icsEscape(desc)}`);
    for (const a of alarms) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(summary)}`, `TRIGGER:${a}`, 'END:VALARM');
    lines.push('END:VEVENT');
  };
  for (const p of products) {
    const label = p.name || 'Product';
    if (p.confirmed && p.warrantyEnd) {
      event(`w-${norm(p.id)}`, p.warrantyEnd, `Warranty ends: ${label}`,
        `Bought ${p.purchaseDate}${p.merchant ? ' from ' + p.merchant : ''}. Book any repair before this date.`, ['-P30D', '-P7D']);
    }
    if (p.returnBy && p.returnBy >= now.toISOString().slice(0, 10)) {
      event(`r-${norm(p.id)}`, p.returnBy, `Return window closes: ${label}`, `Last day to return${p.merchant ? ' to ' + p.merchant : ''}.`, ['-P2D', 'PT9H']);
    }
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
