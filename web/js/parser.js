// Rule-based invoice reader. No AI: regexes and keyword lists only.
// Input: one email or bill as plain text. Output: what kind of document it is,
// the shop, order number, dates, items and anything printed about warranty/returns.
//
// Later, documents with low `confidence` can be sent to the Claude extractor in
// backend/app/pipeline/extractor.py; this module stays the free first pass.

export const MERCHANTS = [
  { name: 'Amazon', domains: ['amazon.in', 'amazon.com', 'amazon.co.uk'], words: ['amazon.in', 'amazon'], returnDays: 10 },
  { name: 'Flipkart', domains: ['flipkart.com'], words: ['flipkart'], returnDays: 7 },
  { name: 'Croma', domains: ['croma.com'], words: ['croma', 'infiniti retail'], returnDays: 7 },
  { name: 'Reliance Digital', domains: ['reliancedigital.in'], words: ['reliance digital'], returnDays: 7 },
  { name: 'Apple', domains: ['apple.com', 'email.apple.com'], words: ['apple store', 'apple india'], returnDays: 14 },
  { name: 'Samsung', domains: ['samsung.com'], words: ['samsung shop', 'samsung india'], returnDays: 7 },
  { name: 'Vijay Sales', domains: ['vijaysales.com'], words: ['vijay sales'], returnDays: 7 },
  { name: 'Tata CLiQ', domains: ['tatacliq.com'], words: ['tata cliq'], returnDays: 7 },
  { name: 'Myntra', domains: ['myntra.com'], words: ['myntra'], returnDays: 14 },
  { name: 'JioMart', domains: ['jiomart.com'], words: ['jiomart'], returnDays: 7 },
  { name: 'Nykaa', domains: ['nykaa.com'], words: ['nykaa'], returnDays: 7 },
  { name: 'Ajio', domains: ['ajio.com'], words: ['ajio'], returnDays: 15 },
  { name: 'boAt', domains: ['boat-lifestyle.com'], words: ['boat-lifestyle'], returnDays: 7 },
];

// Gmail search: run on Google's side so most mail is never downloaded.
export function gmailQuery(days) {
  const from = [...new Set(MERCHANTS.flatMap((m) => m.domains))].map((d) => `from:${d}`).join(' OR ');
  return `newer_than:${days}d ((${from}) OR subject:(invoice OR "order confirmed" OR "your order" OR receipt OR warranty OR delivered OR shipped) OR (has:attachment filename:pdf invoice)) -category:promotions -category:social`;
}

// ---------------------------------------------------------------- dates
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_WORD = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
export const DATE_SRC = [
  '\\d{4}-\\d{1,2}-\\d{1,2}',
  '\\d{1,2}[\\/.\\-]\\d{1,2}[\\/.\\-]\\d{2,4}',
  `\\d{1,2}(?:st|nd|rd|th)?[\\s\\-]+${MONTH_WORD}\\.?,?[\\s\\-]+\\d{2,4}`,
  `${MONTH_WORD}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}`,
].join('|');

function iso(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2000 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Indian bills write day first (10/02/2026 = 10 Feb). Only flip when the first number can't be a month... or the second can't.
export function parseDate(s) {
  if (!s) return null;
  const t = String(s).trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
  if (m) {
    let [a, b, y] = [+m[1], +m[2], +m[3]];
    if (b > 12 && a <= 12) [a, b] = [b, a]; // clearly month/day
    return iso(y, b, a);
  }
  m = t.match(/^(\d{1,2})[\s\-]+([a-z]+)\.?,?[\s\-]+(\d{2,4})$/);
  if (m && MONTHS[m[2].slice(0, 3)]) return iso(+m[3], MONTHS[m[2].slice(0, 3)], +m[1]);
  m = t.match(/^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && MONTHS[m[1].slice(0, 3)]) return iso(+m[3], MONTHS[m[1].slice(0, 3)], +m[2]);
  return null;
}

function labeledDate(text, labels) {
  const re = new RegExp(`(?:${labels})\\s*(?:[:\\-]|is|on)?\\s*(?:[a-z]{3,9},?\\s+)?(${DATE_SRC})`, 'i');
  const m = text.match(re);
  return m ? parseDate(m[1]) : null;
}

export function addMonths(isoDate, months) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12), nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return iso(ny, nm, Math.min(d, last));
}

export function addDays(isoDate, days) {
  const dt = new Date(isoDate + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

// Last covered day: 12 months from 2026-02-11 covers through 2027-02-10.
export function warrantyEnd(start, months) {
  return addDays(addMonths(start, months), -1);
}

export function daysBetween(fromIso, toIso) {
  return Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);
}

// ---------------------------------------------------------------- money
const PRICE_SRC = '(?:₹|rs\\.?|inr)\\s*([\\d,]+(?:\\.\\d{1,2})?)';
export function parseAmount(s) {
  const n = parseFloat(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------- text clean-up
// Shop emails carry invisible direction marks (U+2066–2069), zero-width spaces and curly quotes.
export function normalizeText(s) {
  return String(s || '')
    .replace(/[\u2066-\u2069\u200b-\u200f\u202a-\u202e\u00ad\ufeff]/g, '')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/\u00a0/g, ' ');
}

// Senders and subjects whose bills are not products with a warranty.
const NON_PRODUCT_DOMAINS = ['amazonpay.in', 'bookmyshow.com', 'makemytrip.com', 'goibibo.com', 'cleartrip.com', 'ixigo.com', 'irctc.co.in', 'redbus.in', 'ticketsimply.com', 'camsonline.com', 'kfintech.com', 'mfcentral.com', 'wazirx.com', 'zerodha.com', 'groww.in', 'upstox.com', 'licindia.com', 'policybazaar.com', 'swiggy.in', 'zomato.com', 'blinkit.com', 'zeptonow.com', 'uber.com', 'olacabs.com', 'rapido.bike', 'paytm.com', 'phonepe.com', 'payu.in', 'razorpay.com', 'airtel.in', 'jio.com', 'github.com', 'google.com', 'netflix.com', 'spotify.com', 'ccavenue.com', 'billdesk.in', 'billdesk.com', 'goindigo.in', 'airindia.com', 'akasaair.com', 'cinepolisindia.com', 'pvrcinemas.com', 'skoda-auto.co.in'];
const PERSONAL_DOMAINS = ['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com', 'me.com', 'rediffmail.com', 'proton.me', 'protonmail.com'];
const NON_PRODUCT_SUBJECT = /\b(tickets?|booking|boarding pass|e-?ticket|recharge|bill payment|policy|premium|statement|sip|mutual fund|nav|trade|crypto|ride|trip|flight|hotel|movie|subscription|electricity|broadband|food order|insurance)\b/i;

// ---------------------------------------------------------------- classification
const TYPE_RULES = [
  // Follow-up emails about an order that change nothing we track.
  ['ignore', /^(payment declined|problem during shipping|delivery delayed|delivered in \d+\s*hrs?\b|service has been completed|acknowledgement:|brand warranty support|rate your|review your|how was)/i],
  ['cancellation', /^items? cancell?ed:|\b(has been|was|is) cancell?ed\b|\bcancellation (confirmed|request)|\border cancell?ed\b/i],
  ['return_or_refund', /^your (refund|return) (for|of)\b|^return received for\b|^your return for\b|^refund (issued|processed|initiated)|\brefund (of|has been|is) (initiated|processed|issued)|\breturn (request|pickup|has been)|\breplacement (request|order)\b/i],
  ['delivered', /\b(has been|was|is|successfully) delivered\b|^delivered[:\s]|\bdelivered:\s/i],
  ['shipped', /\b(has been |was |is )?(shipped|dispatched)\b|\bout for delivery\b|\bon its way\b/i],
  ['tax_invoice', /\btax invoice\b|\binvoice (no|number|#|date)\b|\bbill of supply\b|\bcash memo\b|\bretail invoice\b/i],
  ['warranty_card', /\bwarranty (card|certificate|registration)\b|\bproduct registration\b/i],
  ['order_confirmation', /^ordered:|\border (confirmed|placed|received)\b|\bthank(s| you) for (your )?(order|shopping|purchase)\b|\byour order\b|\border (id|no|number|#)\b/i],
];

const PROMO_RE = /\b\d{1,2}\s?% off\b|\bsale (is )?live\b|\bdeal of the day\b|\blimited[- ]time offer\b|\brecommended for you\b|\bprice drop\b|\bback in stock\b|\bwishlist\b|\bnewsletter\b|\bcoupon code\b|\bexclusive offer\b/i;
const NON_PURCHASE_RE = /\b(otp|one[- ]time password|verification code|sign[- ]in attempt|password reset|login alert)\b/i;

function detectMerchant(from, text) {
  const domain = (from.match(/@([\w.-]+)/) || [])[1]?.toLowerCase() || '';
  for (const m of MERCHANTS) if (m.domains.some((d) => domain === d || domain.endsWith('.' + d))) return m.name;
  const lower = text.toLowerCase();
  for (const m of MERCHANTS) if (m.words.some((w) => lower.includes(w))) return m.name;
  const sold = text.match(/\b(?:sold by|seller|billed by)\s*[:\-]?\s*([A-Z][\w&.,' -]{2,40})/);
  return sold ? sold[1].trim().replace(/[.,]$/, '') : null;
}

const ORDER_PATTERNS = [
  /\b(\d{3}-\d{7}-\d{7})\b/, // Amazon
  /\b(OD\d{15,21})\b/, // Flipkart
  /\border\s*(?:id|no\.?|number|#)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-/]{5,30})/i,
];
const INVOICE_RE = /\binvoice\s*(?:no\.?|number|#)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-/]{3,30})/i;

// ---------------------------------------------------------------- items
const SUBJECT_ITEM_PATTERNS = [
  /^(?:your refund for|your return of|return received for)\s+(?:\d+x)?(.+?)\.*$/i,
  /^items? cancell?ed:\s*["']?(.+?)["']?(?:\s+and\s+\d+\s+other\s+items?)?$/i,
  /order of ["'](.+?)["']/i,
  /(?:ordered|delivered|shipped|dispatched|arriving[^:]*|out for delivery|now arriving[^:]*)\s*:\s*["']?(.+?)["']?(?:\s+and\s+\d+\s+more\s+items?)?\.?$/i,
  /your order for (.+?) (?:has been|is|was) /i,
  /(?:order|purchase) (?:for|of) "?(.+?)"? (?:has|is|was|confirmed)/i,
];
const SKIP_LINE = /\b(sub\s?total|grand total|total|shipping|delivery (charge|fee)|convenience fee|handling|tax|gst|cgst|sgst|igst|utgst|cess|discount|coupon|promo|savings|you saved|amount (paid|payable|due)|paid via|balance|round(ing)? off|cod|cash on delivery|invoice|order (id|no|number|date)|qty|quantity|unit price|hsn|sl\.? no|description|mrp|net amount|price|payment|gift (card|wrap)|wallet|emi|bank offer|installation|charges?|service fee|packaging)\b/i;

export function cleanName(s) {
  return s
    .replace(/\s*\|.*$/, '') // Amazon: "Name | B0ABC ( SKU ) HSN:8517 ..."
    .replace(/\bHSN\s*:?\s*\d+.*$/i, '')
    .replace(/\bB0[A-Z0-9]{8}\b.*$/, '') // ASIN tail
    .replace(PRICE_RE_G(), '')
    .replace(/\s+and\s+\d+\s+more\s+items?\.?$/i, '')
    .replace(/^\s*(?:\d+[.)]?\s+)+(?=[A-Za-z])/, '') // leading serial / code numbers "1 8906 "
    .replace(/["]/g, '')
    .replace(/^'+|'+$/g, '')
    .replace(/\s*(\.{3}|…)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function PRICE_RE_G() { return new RegExp(PRICE_SRC, 'gi'); }

function looksLikeProduct(name) {
  const words = name.split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w));
  // Prose and status lines, not product names ("Package was handed to resident", "Refund is now initiated").
  const sentence = /\b(your|has been|have been|thank|please|we|you|will be|is being|delivered|package|parcel|refund|initiated|handed|pre-?book|shipment|arriving|track|pickup|paid|cashback|reward|resident|mins?|thanks|shopping|amount|requested|download|voucher|jobs|labou?r|receipt|amazon prime|membership|renews|renewal|subscription|gift card)\b|delivery and other/i;
  return name.length >= 6 && name.length <= 160 && words.length >= 2 && !SKIP_LINE.test(name) && !sentence.test(name);
}

const PRICE_ONLY = /^(?:(?:₹|rs\.?|inr)\s*)?[\d,]+(?:\.\d{1,2})?$/i;

function itemsFromLines(text) {
  const out = [];
  let prev = '';
  for (const raw of text.split(/\n/)) {
    let line = raw.trim();
    // HTML emails often put the price on its own line, right under the product name.
    if (PRICE_ONLY.test(line) && /₹|rs|inr|\.\d{2}$/i.test(line) && prev) line = `${prev} ${line.startsWith('₹') || /^rs|^inr/i.test(line) ? line : '₹' + line}`;
    prev = raw.trim();
    if (line.length < 8) continue;
    const prices = [...line.matchAll(PRICE_RE_G())].map((m) => parseAmount(m[1]));
    let price = prices.length ? prices[prices.length - 1] : null;
    if (price === null) {
      const bare = line.match(/(?:^|\s)(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d{3,7}\.\d{2})\s*$/); // Flipkart-style bare amounts
      if (!bare) continue;
      price = parseAmount(bare[1]);
    }
    if (!price || SKIP_LINE.test(line.split('|')[0])) continue; // ₹0 lines are free add-ons, not products
    const name = cleanName(
      line.replace(PRICE_RE_G(), ' ')
        .replace(/(?:\s+(?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{2})?%?)+\s*$/, ''), // trailing qty / bare amounts
    );
    if (!looksLikeProduct(name)) continue;
    out.push({ name, price });
    if (out.length >= 10) break;
  }
  return out;
}

function itemKey(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 28);
}

function mergeItems(lists) {
  const seen = new Map();
  for (const list of lists) {
    for (const it of list) {
      const k = itemKey(it.name);
      if (!k) continue;
      const dup = [...seen.keys()].find((s) => s.startsWith(k.slice(0, 16)) || k.startsWith(s.slice(0, 16)));
      if (dup) {
        const cur = seen.get(dup);
        if (cur.price == null && it.price != null) cur.price = it.price;
        if (it.name.length > cur.name.length) cur.name = it.name;
      } else seen.set(k, { ...it });
    }
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------- warranty / returns
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, eighteen: 18, twenty: 20, 'twenty-four': 24 };
const WARRANTY_RE = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|eighteen|twenty|twenty-four)[\s-]*(years?|yrs?|months?|mos?)\b[^.\n]{0,40}?\bwarranty\b|\bwarranty\s*(?:period|of|:|-)?\s*(?:of\s*)?(\d{1,2}|one|two|three|five|six|twelve)[\s-]*(years?|yrs?|months?)\b/i;

const GENERIC_WORDS = new Set(['with', 'from', 'year', 'years', 'month', 'months', 'warranty', 'manufacturer', 'black', 'white', 'blue', 'grey', 'silver', 'star', 'inch', 'litre', 'pack']);

export function warrantyMonthsFrom(text) {
  const m = text.match(WARRANTY_RE);
  if (!m) return null;
  const numRaw = (m[1] || m[3]).toLowerCase();
  const unit = (m[2] || m[4]).toLowerCase();
  const n = NUM_WORDS[numRaw] ?? parseInt(numRaw, 10);
  if (!n) return null;
  const months = unit.startsWith('y') ? n * 12 : n;
  return months > 0 && months <= 240 ? months : null;
}

const RETURN_RE = new RegExp(`\\b(?:return|replacement|exchange)[^.\\n]{0,60}?\\b(?:until|till|by|before|on or before|closes on|ends on|valid till|eligible till)\\s+(?:[a-z]{3,9},?\\s+)?(${DATE_SRC})`, 'i');

// ---------------------------------------------------------------- category (for the warranty hint only)
const CATEGORY_WORDS = [
  ['phone', /\b(iphone|galaxy [a-z]?\d|pixel \d|oneplus|redmi|realme|vivo|oppo|smartphone|mobile phone|5g\b.*\b(gb|ram))/i],
  ['laptop', /\b(laptop|macbook|notebook|thinkpad|vivobook|ideapad|chromebook)\b/i],
  ['tablet', /\b(ipad|tablet|galaxy tab)\b/i],
  ['tv', /\b(smart tv|television|\d{2} ?inch.*tv|oled|qled|led tv)\b/i],
  ['refrigerator', /\b(refrigerator|fridge)\b/i],
  ['washing machine', /\bwashing machine\b/i],
  ['air conditioner', /\b(air conditioner|split ac|window ac|\d(\.\d)? ton)\b/i],
  ['audio', /\b(earbuds|airpods|headphones?|earphones?|neckband|soundbar|speaker|airdopes)\b/i],
  ['wearable', /\b(smart ?watch|watch \d|fitness band|apple watch)\b/i],
  ['appliance', /\b(mixer|grinder|kettle|iron|vacuum|air fryer|microwave|purifier|geyser|chimney|induction)\b/i],
  ['accessory', /\b(charger|cable|power bank|adapter|case|cover|mouse|keyboard|screen guard)\b/i],
];
export function guessCategory(name) {
  for (const [cat, re] of CATEGORY_WORDS) if (re.test(name)) return cat;
  return null;
}

// ---------------------------------------------------------------- main entry
/**
 * @param {{id:string, from?:string, subject?:string, date?:string, text:string, source?:string}} doc
 *   date: ISO date the email arrived (or the file was added).
 */
export function readDocument(doc) {
  const from = normalizeText(doc.from);
  const subject = normalizeText(doc.subject).trim();
  const body = normalizeText(doc.text);
  const all = `${subject}\n${body}`;

  const promo = PROMO_RE.test(all) && !ORDER_PATTERNS.slice(0, 2).some((r) => r.test(all));
  const senderDomain = (from.match(/@([\w.-]+)/) || [])[1]?.toLowerCase() || '';
  const notAProduct = NON_PRODUCT_DOMAINS.some((d) => senderDomain === d || senderDomain.endsWith('.' + d)) || NON_PRODUCT_SUBJECT.test(subject);
  const personal = PERSONAL_DOMAINS.includes(senderDomain);
  const nonPurchase = NON_PURCHASE_RE.test(subject) || ((notAProduct || personal) && doc.source !== 'upload');

  let docType = null;
  for (const [t, re] of TYPE_RULES) {
    if (re.test(subject)) { docType = t; break; }
  }
  if (!docType) for (const [t, re] of TYPE_RULES) if (re.test(body)) { docType = t; break; }

  let orderId = null;
  for (const re of ORDER_PATTERNS) { const m = all.match(re); if (m) { orderId = m[1].toUpperCase(); break; } }
  const invoiceNumber = (all.match(INVOICE_RE) || [])[1]?.toUpperCase() || null;
  const merchant = detectMerchant(from, all);

  const received = doc.date || null;
  let orderDate = labeledDate(all, 'order date|ordered on|order placed on|placed on|date of order|order dt');
  let invoiceDate = labeledDate(all, 'invoice date|bill date|date of invoice|invoice dt|invoice issued on');
  let deliveryDate = labeledDate(all, 'delivered on|delivery date|date of delivery|was delivered on|has been delivered on');
  if (!orderDate && docType === 'order_confirmation' && received) orderDate = received;
  if (!deliveryDate && docType === 'delivered' && received) deliveryDate = received;

  const subjectItems = [];
  for (const re of SUBJECT_ITEM_PATTERNS) {
    const m = subject.match(re);
    if (m) {
      const name = cleanName(m[1]);
      if (looksLikeProduct(name)) subjectItems.push({ name, price: null });
      break;
    }
  }
  // In an email whose subject names the product, body lines only fill in the price: the body of a
  // shipping or delivery email is full of tracking and status lines that look like items.
  let lineItems = itemsFromLines(body);
  if (subjectItems.length && docType !== 'tax_invoice') {
    const sk = itemKey(subjectItems[0].name).slice(0, 16);
    lineItems = lineItems.filter((li) => { const k = itemKey(li.name); return k.startsWith(sk) || sk.startsWith(k.slice(0, 16)); });
  }
  const items = mergeItems([subjectItems, lineItems]).map((it) => ({ ...it, category: guessCategory(it.name) }));

  const totalM = all.match(new RegExp(`(?:grand total|order total|total amount|amount paid|invoice (?:value|total)|total)\\s*[:\\-]?\\s*${PRICE_SRC}`, 'i'));
  const warrantyMonths = warrantyMonthsFrom(all);
  const returnM = all.match(RETURN_RE);

  // A warranty line that names one product ("2 years ... on the air fryer") belongs to that
  // product only. A line that names none ("1 year manufacturer warranty") covers every item.
  if (warrantyMonths) {
    const line = all.split('\n').find((l) => WARRANTY_RE.test(l)) || '';
    const lineLower = line.toLowerCase();
    const named = items.filter((it) => it.name.toLowerCase().split(/[^a-z0-9]+/)
      .some((w) => w.length >= 4 && !GENERIC_WORDS.has(w) && lineLower.includes(w)));
    for (const it of items) it.warrantyMonths = named.length === 0 || named.includes(it) ? warrantyMonths : null;
  }

  const isPurchase = !promo && !nonPurchase && docType !== null && docType !== 'ignore' && Boolean(orderId || invoiceNumber || items.length || docType === 'tax_invoice');

  // How much a human should trust this: 0..1, from which fields were found.
  const found = [docType, merchant, orderId || invoiceNumber, orderDate || invoiceDate || deliveryDate, items.length ? 1 : null];
  const confidence = isPurchase ? found.filter(Boolean).length / found.length : 0;

  return {
    id: doc.id,
    source: doc.source || 'gmail',
    from, subject, received,
    isPurchase,
    docType: isPurchase ? docType : 'not_a_purchase',
    merchant, orderId, invoiceNumber,
    orderDate, invoiceDate, deliveryDate,
    items,
    total: totalM ? parseAmount(totalM[1]) : null,
    warrantyMonths,
    returnBy: returnM ? parseDate(returnM[1]) : null,
    confidence,
  };
}

export { itemKey };
