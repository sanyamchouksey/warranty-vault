import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDocument, parseDate, warrantyEnd, warrantyMonthsFrom, cleanName, gmailQuery } from '../js/parser.js';
import { buildProducts, dueReminders, toICS, warrantyStatus, returnStatus } from '../js/model.js';
import { SAMPLES } from '../js/samples.js';

const byId = Object.fromEntries(SAMPLES.map((s) => [s.id, readDocument(s)]));

test('dates: Indian day-first, words, ISO, invalid', () => {
  assert.equal(parseDate('02.08.2026'), '2026-08-02');
  assert.equal(parseDate('14/12/2025'), '2025-12-14');
  assert.equal(parseDate('12/25/2026'), '2026-12-25'); // only reading that makes sense
  assert.equal(parseDate('5 August 2026'), '2026-08-05');
  assert.equal(parseDate('Aug 5, 2026'), '2026-08-05');
  assert.equal(parseDate('21st Nov 2026'), '2026-11-21');
  assert.equal(parseDate('2026-02-11'), '2026-02-11');
  assert.equal(parseDate('31/02/2026'), null);
});

test('warranty end is the last covered day, month-end safe', () => {
  assert.equal(warrantyEnd('2026-08-03', 12), '2027-08-02');
  assert.equal(warrantyEnd('2026-01-31', 1), '2026-02-27');
});

test('warranty wording', () => {
  assert.equal(warrantyMonthsFrom('1 year manufacturer warranty'), 12);
  assert.equal(warrantyMonthsFrom('Warranty: 6 months'), 6);
  assert.equal(warrantyMonthsFrom('two years brand warranty'), 24);
  assert.equal(warrantyMonthsFrom('no warranty mentioned here'), null);
});

test('Amazon order confirmation', () => {
  const d = byId['sample-1'];
  assert.equal(d.docType, 'order_confirmation');
  assert.equal(d.merchant, 'Amazon');
  assert.equal(d.orderId, '403-1234567-7654321');
  assert.equal(d.orderDate, '2026-08-02');
  assert.equal(d.items.length, 1);
  assert.match(d.items[0].name, /^Samsung Galaxy S24 5G/);
  assert.equal(d.items[0].price, 74999);
  assert.equal(d.items[0].category, 'phone');
});

test('Amazon tax invoice: invoice date, line item, printed warranty', () => {
  const d = byId['sample-2'];
  assert.equal(d.docType, 'tax_invoice');
  assert.equal(d.invoiceDate, '2026-08-03');
  assert.equal(d.orderDate, '2026-08-02');
  assert.equal(d.invoiceNumber, 'IN-BLR7-1180042');
  assert.equal(d.warrantyMonths, 12);
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].name, 'Samsung Galaxy S24 5G (Onyx Black, 8GB, 128GB)');
});

test('delivered email: delivery date and printed return deadline', () => {
  const d = byId['sample-3'];
  assert.equal(d.docType, 'delivered');
  assert.equal(d.deliveryDate, '2026-08-05');
  assert.equal(d.returnBy, '2026-08-12');
});

test('Flipkart, Croma, promo, cancellation', () => {
  assert.equal(byId['sample-4'].orderId, 'OD332145678901234500');
  assert.equal(byId['sample-4'].items[0].price, 22900);
  assert.equal(byId['sample-6'].merchant, 'Croma');
  assert.equal(byId['sample-6'].invoiceDate, '2025-12-14');
  assert.equal(byId['sample-6'].items.length, 1, 'installation line is not a product');
  assert.equal(byId['sample-7'].isPurchase, false);
  assert.equal(byId['sample-8'].docType, 'cancellation');
});

test('a warranty line that names one item applies to that item only', () => {
  const d = readDocument({ id: 'vs', source: 'upload', subject: 'invoice.pdf', text: `Vijay Sales (India) Pvt Ltd - TAX INVOICE
Invoice No: VS-MUM-204417
Invoice Date: 20/10/2026
1 Philips Air Fryer HD9252/90 4.1L 1 Rs. 7,499.00
2 Prestige Electric Kettle PKOSS 1.5L 1 Rs. 1,195.00
Grand Total Rs. 8,694.00
Warranty: 2 years manufacturer warranty on the air fryer.` });
  assert.equal(d.merchant, 'Vijay Sales');
  assert.deepEqual(d.items.map((i) => [i.name, i.warrantyMonths]), [
    ['Philips Air Fryer HD9252/90 4.1L', 24],
    ['Prestige Electric Kettle PKOSS 1.5L', null],
  ]);
  const ps = buildProducts([d]);
  assert.deepEqual(ps.map((p) => p.printedWarrantyMonths), [24, null]);
});

test('real-world Amazon subjects: hidden marks, curly quotes, "and 1 more item"', () => {
  const d = readDocument({ id: 'a', from: 'Amazon.in <shipment-tracking@amazon.in>', date: '2026-07-23',
    subject: 'Delivered: ‘⁦Philips Steam Iron GC1905 1440W⁩...’ and ⁦1⁩ more item',
    text: 'Delivered in 6 h mins. Package was handed to resident.\nTrack package\n₹ 1,299.00' });
  assert.equal(d.docType, 'delivered');
  assert.deepEqual(d.items.map((i) => i.name), ['Philips Steam Iron GC1905 1440W']);
  const o = readDocument({ id: 'b', from: 'Amazon.in <auto-confirm@amazon.in>', date: '2026-07-20',
    subject: 'Ordered: ‘Philips Steam Iron GC1905 1440W...’', text: 'Order # 402-1111111-2222222\nArriving Thursday' });
  assert.equal(o.items[0].name, 'Philips Steam Iron GC1905 1440W');
  // The delivery email has no order number but joins the order by product name.
  const ps = buildProducts([o, d]);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].deliveryDate, '2026-07-23');
});

test('Amazon split shipment: "Ordered" joins the shipment with another order number; full name from body', () => {
  const ordered = readDocument({ id: 'o', from: 'Amazon.in <auto-confirm@amazon.in>', date: '2026-10-07',
    subject: 'Ordered: "Acme (164 cm) 65 inch X..." and 1 more item',
    text: 'Order # 403-2340644-4945138\nAcme (164 cm) 65 inch X Pro 4K Smart TV\n₹ 54,999.00\nArriving Friday' });
  assert.equal(ordered.docType, 'order_confirmation');
  assert.equal(ordered.items[0].name, 'Acme (164 cm) 65 inch X Pro 4K Smart TV');
  assert.equal(ordered.items[0].price, 54999);
  const shipped = readDocument({ id: 's', from: 'Amazon.in <shipment-tracking@amazon.in>', date: '2026-10-08', subject: 'Shipped: "Acme (164 cm) 65 inch X..."', text: 'Order # 403-6734761-7048342' });
  const delivered = readDocument({ id: 'd', from: 'Amazon.in <shipment-tracking@amazon.in>', date: '2026-10-10', subject: 'Delivered: "Acme (164 cm) 65 inch X..."', text: 'Order # 403-6734761-7048342' });
  const ps = buildProducts([ordered, shipped, delivered]);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].name, 'Acme (164 cm) 65 inch X Pro 4K Smart TV');
  assert.equal(ps[0].deliveryDate, '2026-10-10');
});

test('Amazon refund / cancellation emails remove the product; status emails are ignored', () => {
  const from = 'Amazon.in <auto-confirm@amazon.in>';
  const ordered = readDocument({ id: 'o1', from, date: '2026-10-01', subject: 'Ordered: "GLOSY Linen Pants for man..."', text: 'Order # 403-1000000-2000000' });
  const refund = readDocument({ id: 'r1', from, date: '2026-10-09', subject: 'Your refund for GLOSY Linen Pants for man ....', text: '' });
  assert.equal(refund.docType, 'return_or_refund');
  assert.equal(buildProducts([ordered, refund]).length, 0);
  const tv = readDocument({ id: 'o2', from, date: '2026-10-01', subject: 'Ordered: "Redmi 15C 5G Prime Edition..."', text: 'Order # 403-3000000-4000000' });
  const cancel = readDocument({ id: 'c2', from, date: '2026-10-02', subject: 'Item cancelled: "Redmi 15C 5G Prime Edition..."', text: '' });
  assert.equal(cancel.docType, 'cancellation');
  assert.equal(buildProducts([tv, cancel]).length, 0);
  for (const subject of ['Payment declined: Update your information so we can ship your order.', 'Delivered in 4 hrs 43 mins', 'Brand Warranty Support for your Bajaj Iron']) {
    assert.equal(readDocument({ id: 'x', from, subject, text: 'Order # 403-5000000-6000000' }).isPurchase, false, subject);
  }
  assert.equal(readDocument({ id: 'g', from: 'Someone <someone@gmail.com>', subject: 'Invoice for your order', text: 'Invoice No: 12345' }).isPurchase, false);
});

test('bills that are not products are skipped', () => {
  assert.equal(readDocument({ id: 't', from: 'BookMyShow <tickets@bookmyshow.com>', subject: 'Your tickets for Sunday', text: 'Booking ID: ABCD1234 Invoice No: BMS-99 ₹ 450' }).isPurchase, false);
  assert.equal(readDocument({ id: 'p', from: 'Amazon Pay <no-reply@amazonpay.in>', subject: 'Payment successful', text: 'Order ID: 123456789 ₹ 199' }).isPurchase, false);
  assert.equal(readDocument({ id: 'r', from: 'x@amazon.in', subject: 'Refund of ₹499 is now initiated.', text: '' }).items.length, 0);
});

test('cleanName strips Amazon tails and serials', () => {
  assert.equal(cleanName('1 Echo Dot (5th Gen) | B09B8V1LZ3 ( B09B8V1LZ3 ) HSN:8518 ₹4,236.44'), 'Echo Dot (5th Gen)');
});

test('three Amazon emails become one product dated by the invoice', () => {
  const docs = Object.values(byId);
  const products = buildProducts(docs);
  const phone = products.filter((p) => p.merchant === 'Amazon');
  assert.equal(phone.length, 1);
  const p = phone[0];
  assert.equal(p.purchaseDate, '2026-08-03');
  assert.equal(p.purchaseBasis, 'invoice date');
  assert.equal(p.printedWarrantyMonths, 12);
  assert.equal(p.returnBy, '2026-08-12');
  assert.equal(p.returnBasis, 'printed on the email');
  assert.equal(p.confirmed, false);
  assert.equal(p.warrantyEnd, null, 'no end date until the user confirms');
  assert.equal(products.some((p) => p.merchant === 'Myntra'), false, 'cancelled order dropped');
});

test('user confirmation sets the warranty end and status', () => {
  const docs = Object.values(byId);
  const id = buildProducts(docs).find((p) => p.merchant === 'Amazon').id;
  const [p] = buildProducts(docs, { [id]: { confirmed: true, warrantyMonths: 12 } }).filter((x) => x.id === id);
  assert.equal(p.warrantyEnd, '2027-08-02');
  assert.equal(warrantyStatus(p, '2027-07-10').kind, 'soon');
  assert.equal(warrantyStatus(p, '2026-12-01').kind, 'covered');
  assert.equal(warrantyStatus(p, '2027-08-03').kind, 'expired');
});

test('Flipkart return window estimated from delivery date', () => {
  const p = buildProducts(Object.values(byId)).find((x) => x.merchant === 'Flipkart');
  assert.equal(p.returnBy, '2026-11-28');
  assert.equal(p.returnBasis, 'typical for Flipkart');
  assert.equal(returnStatus(p, '2026-11-27').label, 'Return closes in 1 day');
});

test('ignored and manual products', () => {
  const docs = Object.values(byId);
  const id = buildProducts(docs).find((p) => p.merchant === 'Croma').id;
  const out = buildProducts(docs, {
    [id]: { ignored: true },
    'manual:1': { manual: true, name: 'Kent RO purifier', purchaseDate: '2026-01-10', warrantyMonths: 12, confirmed: true },
  });
  assert.equal(out.some((p) => p.id === id), false);
  assert.equal(out.find((p) => p.id === 'manual:1').warrantyEnd, '2027-01-09');
});

test('reminders: 30 and 7 days for warranty, nearest only on catch-up', () => {
  const p = { id: 'x', name: 'Phone', confirmed: true, warrantyEnd: '2027-08-02', returnBy: '2026-08-12' };
  assert.deepEqual(dueReminders([p], '2027-06-30'), []);
  assert.equal(dueReminders([p], '2027-07-05')[0].id, 'x|warranty|30');
  assert.deepEqual(dueReminders([p], '2027-07-30').map((r) => r.id), ['x|warranty|7']);
  assert.deepEqual(dueReminders([p], '2026-08-10').map((r) => r.kind), ['return']);
  assert.deepEqual(dueReminders([p], '2027-08-03'), []);
});

test('calendar file has events and alarms', () => {
  const ics = toICS([{ id: 'a/b', name: 'Phone, black', confirmed: true, warrantyEnd: '2027-08-02', purchaseDate: '2026-08-03', merchant: 'Amazon', returnBy: null }], new Date('2026-11-27T00:00:00Z'));
  assert.match(ics, /DTSTART;VALUE=DATE:20270802/);
  assert.match(ics, /TRIGGER:-P30D/);
  assert.match(ics, /SUMMARY:Warranty ends: Phone\\, black/);
});

test('gmail query covers shops and skips promotions', () => {
  const q = gmailQuery(365);
  assert.match(q, /newer_than:365d/);
  assert.match(q, /from:flipkart\.com/);
  assert.match(q, /-category:promotions/);
});
