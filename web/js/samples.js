// Made-up sample emails in the shape real Indian shop emails take.
// Used by "Try with sample emails" and by the tests. No real people or orders.
export const SAMPLES = [
  {
    id: 'sample-1', source: 'sample', date: '2026-08-02',
    from: 'Amazon.in <auto-confirm@amazon.in>',
    subject: 'Your Amazon.in order of "Samsung Galaxy S24 5G (Onyx Black, 8GB, 128GB)..."',
    text: `Hello,
Thank you for shopping with us. We'll send a confirmation when your item ships.
Order Details
Order #403-1234567-7654321
Placed on Sunday, 2 August 2026
Samsung Galaxy S24 5G (Onyx Black, 8GB, 128GB)  ₹74,999.00
Sold by: Appario Retail Private Ltd
Item Subtotal: ₹74,999.00
Order Total: ₹74,999.00`,
  },
  {
    id: 'sample-2', source: 'sample', date: '2026-08-03',
    from: 'Amazon.in <auto-confirm@amazon.in>',
    subject: 'Tax invoice for your Amazon.in order 403-1234567-7654321',
    text: `Tax Invoice/Bill of Supply/Cash Memo
(Original for Recipient)
Sold By : Appario Retail Private Ltd
Order Number: 403-1234567-7654321
Order Date: 02.08.2026
Invoice Number : IN-BLR7-1180042
Invoice Date : 03.08.2026
Sl. No | Description | Unit Price | Qty | Net Amount | Tax Rate | Total Amount
1 Samsung Galaxy S24 5G (Onyx Black, 8GB, 128GB) | B0CS5XW6TN ( SM-S921BZKCINS ) HSN:8517 ₹63,558.47 1 ₹63,558.47 18% ₹74,999.00
Warranty: 1 year manufacturer warranty for device and 6 months for in-box accessories
TOTAL: ₹74,999.00`,
  },
  {
    id: 'sample-3', source: 'sample', date: '2026-08-05',
    from: 'Amazon.in <shipment-tracking@amazon.in>',
    subject: 'Delivered: "Samsung Galaxy S24 5G (Onyx Black, 8GB, 128GB)..."',
    text: `Your package was delivered.
Order #403-1234567-7654321
Delivered on Wednesday, 5 August 2026
Return window closes on 12 August 2026.`,
  },
  {
    id: 'sample-4', source: 'sample', date: '2026-11-18',
    from: 'Flipkart <no-reply@nct.flipkart.com>',
    subject: 'Your Order for Apple AirPods Pro (2nd generation) with MagSafe Case has been successfully placed',
    text: `Hi there, your order has been placed.
Order ID OD332145678901234500
Order Date: 18-11-2026
Apple AirPods Pro (2nd generation) with MagSafe Case   Rs. 22,900
Amount Paid: Rs. 22,900`,
  },
  {
    id: 'sample-5', source: 'sample', date: '2026-11-21',
    from: 'Flipkart <no-reply@nct.flipkart.com>',
    subject: 'Delivered: Apple AirPods Pro (2nd generation) with MagSafe Case',
    text: `Your item has been delivered.
Order ID OD332145678901234500
Delivered on 21 Nov 2026`,
  },
  {
    id: 'sample-6', source: 'sample', date: '2025-12-14',
    from: 'Croma <noreply@croma.com>',
    subject: 'Your Croma invoice CRM-DEL-55821',
    text: `Infiniti Retail Ltd (Croma)
Retail Invoice
Invoice No: CRM-DEL-55821
Invoice Date: 14/12/2025
LG 1.5 Ton 5 Star Split AC (RS-Q19YNZE)  ₹46,490.00
Installation charges  ₹0.00
Grand Total ₹46,490.00
1 year comprehensive warranty, 10 years warranty on compressor.`,
  },
  {
    id: 'sample-7', source: 'sample', date: '2026-11-20',
    from: 'Amazon.in <store-news@amazon.in>',
    subject: 'Great Indian Festival: up to 70% off on headphones',
    text: 'Deal of the day. Recommended for you based on your browsing. Limited time offer.',
  },
  {
    id: 'sample-8', source: 'sample', date: '2026-11-10',
    from: 'Myntra <orders@myntra.com>',
    subject: 'Your order has been cancelled',
    text: `Order No: MYN-88231907
Your order for Puma Running Shoes has been cancelled. Refund of Rs. 3,499 has been initiated.`,
  },
];
