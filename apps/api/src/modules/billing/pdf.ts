/**
 * Invoice, credit note and receipt PDFs (A4, the bundled DejaVu fonts so ₹ prints — lib/export.ts).
 *
 * A tax invoice prints every particular of CGST Rules rule 46 that is configured: supplier name, address and GSTIN,
 * a serial number of at most 16 characters, the date, the recipient's name, address and GSTIN (when registered), the
 * SAC, description, quantity, taxable value, the rate and amount of CGST / SGST or IGST, the place of supply with its
 * state, whether tax is payable on reverse charge, and the authorised signatory. Nothing missing is invented: an empty
 * seller field prints as "not configured", and without a seller GSTIN the document is titled "Invoice" and says no GST
 * was charged. Every document also shows its payment status, amount paid, the remaining balance, the last payment
 * reference and the payment instructions.
 */
import PDFDocument from 'pdfkit';
import { DateTime } from 'luxon';
import { PDF_FONTS } from '../../lib/export.js';
import { rupees, rupeesInWords, stateName } from './money.js';
import type { SellerProfile } from './settings.js';

const BLUE = '#1F4E79';
const GREY = '#555555';
const dayText = (iso: string | null | undefined) => (iso ? DateTime.fromISO(String(iso).slice(0, 10)).toFormat('d LLL yyyy') : '—');

function newDoc(title: string) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 40, left: 40, right: 40 }, info: { Title: title, Author: 'iamin365', Creator: 'iamin365' } });
  doc.registerFont('body', PDF_FONTS.body);
  doc.registerFont('bold', PDF_FONTS.bold);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

const L = 40;
const W = 595.28 - 80;

function sellerBlock(doc: PDFKit.PDFDocument, s: SellerProfile, y: number, width: number) {
  const nc = 'not configured';
  doc.font('bold').fontSize(12).fillColor('#000000').text(s.legalName ?? 'Supplier name not configured', L, y, { width });
  if (s.tradeName && s.tradeName !== s.legalName) doc.font('body').fontSize(9).fillColor(GREY).text(`Trading as ${s.tradeName}`, L, doc.y, { width });
  doc.font('body').fontSize(8.5).fillColor('#333333').text(s.address ?? `Address ${nc}`, L, doc.y + 1, { width });
  const rows = [
    // No GSTIN field at all on an unregistered seller's document (GST_INVOICE_RULES.md §10).
    ...(s.gstin ? [`GSTIN: ${s.gstin}`] : []),
    `State: ${s.stateCode ? `${stateName(s.stateCode) ?? ''} (${s.stateCode})` : nc}`,
    ...(s.pan ? [`PAN: ${s.pan}`] : []),
    ...([s.email, s.phone].some(Boolean) ? [[s.email, s.phone].filter(Boolean).join(' · ')] : []),
  ];
  for (const r of rows) doc.text(r, L, doc.y + 1, { width });
  return doc.y;
}

function kv(doc: PDFKit.PDFDocument, rows: Array<[string, string]>, x: number, y: number, width: number, labelW = 92) {
  let cy = y;
  for (const [k, v] of rows) {
    doc.font('body').fontSize(8.5).fillColor(GREY).text(k, x, cy, { width: labelW, lineBreak: false });
    doc.font('bold').fontSize(8.5).fillColor('#000000').text(v, x + labelW, cy, { width: width - labelW });
    cy = Math.max(doc.y, cy + 12) + 1;
  }
  return cy;
}

function box(doc: PDFKit.PDFDocument, title: string, y: number, draw: (top: number) => number) {
  doc.font('bold').fontSize(9).fillColor(BLUE).text(title.toUpperCase(), L, y, { width: W });
  const top = doc.y + 3;
  const end = draw(top + 4);
  doc.rect(L - 4, top, W + 8, end - top + 4).lineWidth(0.5).strokeColor('#BBBBBB').stroke();
  return end + 12;
}

function footer(doc: PDFKit.PDFDocument, lines: string[]) {
  const fy = doc.page.height - 40 - 12 * lines.length - 4;
  doc.moveTo(L, fy).lineTo(L + W, fy).lineWidth(0.4).strokeColor('#999999').stroke();
  lines.forEach((t, i) => doc.font('body').fontSize(7.5).fillColor('#666666').text(t, L, fy + 4 + i * 12, { width: W, align: 'center', lineBreak: false }));
}

const statusText = (inv: any) =>
  inv.status === 'VOID' ? 'Void (cancelled by credit note)' : inv.outstandingPaise === 0 ? 'Paid' : inv.paidPaise > 0 ? 'Partially paid' : inv.overdue ? 'Unpaid — overdue' : 'Unpaid';

/** `inv` is presentInvoice(...) output; `related` the invoice a credit note is against. */
export async function invoicePdf(inv: any, opts: { related?: { number: string; issueDate: string } | null } = {}): Promise<Buffer> {
  const isCN = inv.kind === 'CREDIT_NOTE';
  const s: SellerProfile = inv.seller ?? {};
  const gst = inv.supplyType !== 'NO_GST';
  const title = isCN ? 'CREDIT NOTE' : gst ? 'TAX INVOICE' : 'INVOICE';
  const { doc, done } = newDoc(`${title} ${inv.number}`);
  doc.font('bold').fontSize(8).fillColor('#083E5A').text('iamin365', L, 40, { lineBreak: false });
  doc.font('bold').fontSize(18).fillColor(BLUE).text(title, L, 40, { width: W, align: 'right' });
  if (!isCN && gst) doc.font('body').fontSize(7.5).fillColor(GREY).text('ORIGINAL FOR RECIPIENT', L, doc.y, { width: W, align: 'right' });
  let y = 70;
  const sellerEnd = sellerBlock(doc, s, y, W * 0.55);
  const metaRows: Array<[string, string]> = [
    [isCN ? 'Credit note no.' : 'Invoice no.', inv.number],
    [isCN ? 'Date' : 'Invoice date', dayText(inv.issueDate)],
    ...(isCN ? ([['Against invoice', opts.related ? `${opts.related.number} (${dayText(opts.related.issueDate)})` : (inv.relatedInvoiceNumber ?? '—')]] as Array<[string, string]>) : ([['Due date', dayText(inv.dueDate)]] as Array<[string, string]>)),
    ...(inv.periodFrom ? ([['Service period', `${dayText(inv.periodFrom)} – ${dayText(inv.periodTo)}`]] as Array<[string, string]>) : []),
    ...(gst || isCN
      ? ([
          ['Place of supply', inv.placeOfSupply ? `${inv.placeOfSupplyName ?? ''} (${inv.placeOfSupply})` : 'Not known'],
          ['Tax payable on reverse charge', 'No'],
        ] as Array<[string, string]>)
      : []),
  ];
  const metaEnd = kv(doc, metaRows, L + W * 0.58, y, W * 0.42, 86);
  y = Math.max(sellerEnd, metaEnd) + 14;

  const b = inv.buyer ?? {};
  y = box(doc, isCN ? 'Issued to' : 'Bill to', y, (top) => {
    doc.font('bold').fontSize(10).fillColor('#000000').text(b.name ?? '', L + 4, top, { width: W - 8 });
    if (b.address) doc.font('body').fontSize(8.5).fillColor('#333333').text(b.address, L + 4, doc.y + 1, { width: W - 8 });
    const extra = [
      b.stateCode ? `State: ${stateName(b.stateCode) ?? ''} (${b.stateCode})` : null,
      `GSTIN: ${b.gstin ?? 'Unregistered'}`,
      [b.email, b.phone].filter(Boolean).join(' · ') || null,
    ].filter(Boolean) as string[];
    for (const t of extra) doc.font('body').fontSize(8.5).fillColor('#333333').text(t, L + 4, doc.y + 1, { width: W - 8 });
    return doc.y;
  });

  // Lines
  const cols = [
    { h: '#', w: 22, a: 'left' as const },
    { h: 'Description', w: W - 22 - 60 - 34 - 90 - 95, a: 'left' as const },
    { h: 'SAC', w: 60, a: 'left' as const },
    { h: 'Qty', w: 34, a: 'right' as const },
    { h: 'Rate', w: 90, a: 'right' as const },
    { h: 'Taxable value', w: 95, a: 'right' as const },
  ];
  const row = (vals: string[], yy: number, bold = false) => {
    let x = L;
    let h = 0;
    vals.forEach((v, i) => {
      doc.font(bold ? 'bold' : 'body').fontSize(8.5).fillColor('#000000').text(v, x + 3, yy + 4, { width: cols[i]!.w - 6, align: cols[i]!.a });
      h = Math.max(h, doc.y - yy);
      x += cols[i]!.w;
    });
    return yy + h + 4;
  };
  doc.rect(L, y, W, 18).fillColor('#E8EEF5').fill();
  y = row(cols.map((c) => c.h), y, true);
  (inv.lines ?? []).forEach((l: any, i: number) => {
    y = row([String(i + 1), l.description, l.sacCode ?? '—', String(l.quantity ?? 1), rupees(Number(l.ratePaise)), rupees(Number(l.taxablePaise))], y);
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.3).strokeColor('#CCCCCC').stroke();
  });
  y += 8;

  // Totals
  const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;
  const totals: Array<[string, string]> = [['Taxable value', rupees(inv.taxablePaise)]];
  if (inv.supplyType === 'INTRA_STATE') totals.push([`CGST @ ${pct(inv.gstRateBp / 2)}`, rupees(inv.cgstPaise)], [`SGST @ ${pct(inv.gstRateBp / 2)}`, rupees(inv.sgstPaise)]);
  if (inv.supplyType === 'INTER_STATE') totals.push([`IGST @ ${pct(inv.gstRateBp)}`, rupees(inv.igstPaise)]);
  totals.push([isCN ? 'Credit note total' : 'Invoice total', rupees(inv.totalPaise)]);
  const tx = L + W - 230;
  for (const [i, [k, v]] of totals.entries()) {
    const last = i === totals.length - 1;
    doc.font(last ? 'bold' : 'body').fontSize(last ? 10 : 9).fillColor('#000000').text(k, tx, y, { width: 130, lineBreak: false });
    doc.text(v, tx + 130, y, { width: 100, align: 'right', lineBreak: false });
    y += last ? 16 : 13;
  }
  doc.font('body').fontSize(8).fillColor('#333333').text(rupeesInWords(inv.totalPaise), L, y, { width: W, align: 'right' });
  y = doc.y + 6;
  if (!gst) {
    doc.font('body').fontSize(8).fillColor('#8A1F11').text('GST not charged: the supplier’s GSTIN is not configured. This is not a tax invoice.', L, y, { width: W });
    y = doc.y + 6;
  }
  if (isCN && inv.reason) {
    doc.font('body').fontSize(8.5).fillColor('#333333').text(`Reason: ${inv.reason}`, L, y, { width: W });
    y = doc.y + 6;
  }

  if (!isCN) {
    y = box(doc, 'Payment status', y + 4, (top) =>
      kv(
        doc,
        [
          ['Status', statusText(inv)],
          ['Amount paid', rupees(inv.paidPaise)],
          ...(inv.creditedPaise ? ([['Credited', rupees(inv.creditedPaise)]] as Array<[string, string]>) : []),
          ['Remaining', rupees(inv.outstandingPaise)],
          ['Payment reference', inv.lastPayment?.reference ?? '—'],
        ],
        L + 4,
        top,
        W - 8,
        110,
      ),
    );
    const how = [s.paymentInstructions, s.bankDetails, inv.payLink ? `Pay online: ${inv.payLink}` : null].filter(Boolean) as string[];
    if (how.length && inv.outstandingPaise > 0) {
      y = box(doc, 'How to pay', y, (top) => {
        doc.font('body').fontSize(8.5).fillColor('#333333').text(how.join('\n'), L + 4, top, { width: W - 8 });
        return doc.y;
      });
    }
  }

  doc.font('body').fontSize(8.5).fillColor('#000000').text(`For ${s.legalName ?? 'the supplier'}`, L + W - 220, Math.max(y + 10, doc.y + 10), { width: 220, align: 'right' });
  doc.font('bold').text(s.signatory ? `${s.signatory}, Authorised signatory` : 'Authorised signatory (not configured)', L + W - 220, doc.y + 18, { width: 220, align: 'right' });
  footer(doc, [
    'This is a computer-generated document; a signature is not required when issued electronically.',
    [s.supportEmail, s.supportPhone].some(Boolean) ? `Questions about this ${isCN ? 'credit note' : 'invoice'}: ${[s.supportEmail, s.supportPhone].filter(Boolean).join(' · ')}` : 'iamin365',
  ]);
  doc.end();
  return done;
}

export async function receiptPdf(r: { number: string; issuedAt: string | Date; paidAt: string | Date; amountPaise: number; appliedPaise: number; creditPaise: number; method: string; provider: string; reference: string }, inv: any): Promise<Buffer> {
  const s: SellerProfile = inv.seller ?? {};
  const { doc, done } = newDoc(`Receipt ${r.number}`);
  doc.font('bold').fontSize(8).fillColor('#083E5A').text('iamin365', L, 40, { lineBreak: false });
  doc.font('bold').fontSize(18).fillColor(BLUE).text('PAYMENT RECEIPT', L, 40, { width: W, align: 'right' });
  let y = sellerBlock(doc, s, 70, W * 0.55);
  const metaEnd = kv(doc, [['Receipt no.', r.number], ['Date', dayText(new Date(r.issuedAt).toISOString())]], L + W * 0.58, 70, W * 0.42, 86);
  y = Math.max(y, metaEnd) + 14;
  const b = inv.buyer ?? {};
  y = box(doc, 'Received from', y, (top) => {
    doc.font('bold').fontSize(10).fillColor('#000000').text(b.name ?? '', L + 4, top, { width: W - 8 });
    if (b.address) doc.font('body').fontSize(8.5).fillColor('#333333').text(b.address, L + 4, doc.y + 1, { width: W - 8 });
    if (b.gstin) doc.font('body').fontSize(8.5).text(`GSTIN: ${b.gstin}`, L + 4, doc.y + 1, { width: W - 8 });
    return doc.y;
  });
  y = box(doc, 'Payment', y, (top) =>
    kv(
      doc,
      [
        ['Amount received', rupees(r.amountPaise)],
        ['In words', rupeesInWords(r.amountPaise)],
        ['Against invoice', `${inv.number} (${dayText(inv.issueDate)})`],
        ['Applied to invoice', rupees(r.appliedPaise)],
        ...(r.creditPaise ? ([['Held as credit', `${rupees(r.creditPaise)} (applied to your next invoice)`]] as Array<[string, string]>) : []),
        ['Paid on', DateTime.fromJSDate(new Date(r.paidAt), { zone: 'Asia/Kolkata' }).toFormat('d LLL yyyy, HH:mm') + ' IST'],
        ['Method', `${r.method} (${r.provider === 'MOCK' ? 'test payment' : r.provider.toLowerCase()})`],
        ['Payment reference', r.reference],
        ['Invoice balance now', rupees(inv.outstandingPaise)],
      ],
      L + 4,
      top,
      W - 8,
      120,
    ),
  );
  void y;
  footer(doc, ['This receipt acknowledges a payment; the tax invoice is the GST document.', [s.supportEmail, s.supportPhone].filter(Boolean).join(' · ') || 'iamin365']);
  doc.end();
  return done;
}
