import PDFDocument from 'pdfkit';
import { openSync } from 'fontkit';
import bidiFactory from 'bidi-js';
import { resolve } from 'node:path';
import { CUSTOMER_CARE_CONTACTS } from '@drivx/domain';

export type PdfRow = { label: string; value: string };
export type PdfSection = { title: string; rows: PdfRow[] };
type FontName = 'NotoSans' | 'NotoSansDevanagari' | 'NotoSansBengali' | 'NotoSansGujarati' |
  'NotoSansGurmukhi' | 'NotoSansKannada' | 'NotoSansMalayalam' | 'NotoSansTamil' |
  'NotoSansTelugu' | 'NotoSansOriya' | 'NotoSansArabic';

const fontDirectory = resolve(__dirname, '../../src/lib/assets/invoice-fonts');
const logoPath = resolve(__dirname, '../../src/lib/assets/drivx-horizontal-lockup.png');
const fonts: FontName[] = ['NotoSans', 'NotoSansDevanagari', 'NotoSansBengali', 'NotoSansGujarati',
  'NotoSansGurmukhi', 'NotoSansKannada', 'NotoSansMalayalam', 'NotoSansTamil',
  'NotoSansTelugu', 'NotoSansOriya', 'NotoSansArabic'];
const fontPath = (name: FontName) => resolve(fontDirectory, `${name}-Regular.ttf`);
const fontCache = new Map<FontName, ReturnType<typeof openSync>>();
const fontFor = (name: FontName) => {
  let font = fontCache.get(name);
  if (!font) { font = openSync(fontPath(name)); fontCache.set(name, font); }
  return font;
};
const bidi = bidiFactory();
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const words = new Intl.Segmenter('und', { granularity: 'word' });

function preferredFont(code: number): FontName {
  if (code >= 0x0900 && code <= 0x097f) return 'NotoSansDevanagari';
  if (code >= 0x0980 && code <= 0x09ff) return 'NotoSansBengali';
  if (code >= 0x0a00 && code <= 0x0a7f) return 'NotoSansGurmukhi';
  if (code >= 0x0a80 && code <= 0x0aff) return 'NotoSansGujarati';
  if (code >= 0x0b00 && code <= 0x0b7f) return 'NotoSansOriya';
  if (code >= 0x0b80 && code <= 0x0bff) return 'NotoSansTamil';
  if (code >= 0x0c00 && code <= 0x0c7f) return 'NotoSansTelugu';
  if (code >= 0x0c80 && code <= 0x0cff) return 'NotoSansKannada';
  if (code >= 0x0d00 && code <= 0x0d7f) return 'NotoSansMalayalam';
  if ((code >= 0x0600 && code <= 0x08ff) || (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)) return 'NotoSansArabic';
  return 'NotoSans';
}

function supports(name: FontName, value: string): boolean {
  const font = fontFor(name);
  if (!('hasGlyphForCodePoint' in font)) return false;
  return Array.from(value).every((char) => {
    const code = char.codePointAt(0)!;
    return code === 0x200c || code === 0x200d || code === 0xfe0f || font.hasGlyphForCodePoint(code);
  });
}

/** Retain the old compact layout for uncomplicated Latin documents. */
export function needsMultilingualLayout(values: Array<string | undefined>): boolean {
  return values.some((value) => !!value && (value.length > 80 ||
    /[^\x20-\x7e\t\n\r₹·•–—“”’]/u.test(value)));
}

type Run = { font: FontName; text: string; level: number; start: number; end: number };

function logicalRuns(value: string): { text: string; runs: Run[] } {
  // Use grapheme clusters so vowel signs and conjuncts stay with their base characters.
  const clusters = Array.from(graphemes.segment(value.normalize('NFC')), (part) => part.segment);
  let clean = '';
  const pieces: Array<{ font: FontName; text: string; start: number; end: number }> = [];
  let previous: FontName = 'NotoSans';
  for (const cluster of clusters) {
    const first = Array.from(cluster).find((char) => !/[\s\u200c\u200d\ufe0f]/u.test(char)) ?? cluster[0] ?? ' ';
    const preferred: FontName = /^\s+$/u.test(cluster) ? previous : preferredFont(first.codePointAt(0) ?? 32);
    const font: FontName | undefined = supports(preferred, cluster) ? preferred : fonts.find((name) => supports(name, cluster));
    // Explicit code points preserve information when no bundled font covers a character.
    const rendered = font ? cluster : Array.from(cluster, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase()}]`).join('');
    const selected: FontName = font ?? 'NotoSans';
    const start = clean.length;
    clean += rendered;
    pieces.push({ font: selected, text: rendered, start, end: clean.length });
    previous = selected;
  }
  const embedding = bidi.getEmbeddingLevels(clean, 'ltr');
  const runs: Run[] = [];
  for (const piece of pieces) {
    // A grapheme may contain multiple UTF-16 code units, all rendered in one font.
    const level = embedding.levels[piece.start] ?? 0;
    const last = runs[runs.length - 1];
    if (last && last.font === piece.font && last.level === level && last.end === piece.start) {
      last.text += piece.text; last.end = piece.end;
    } else runs.push({ ...piece, level });
  }
  const order = Array.from({ length: clean.length }, (_, index) => index);
  for (const segment of bidi.getReorderSegments(clean, embedding)) {
    const start = segment[0]!, end = segment[1]!;
    const reversed = order.slice(start, end + 1).reverse();
    order.splice(start, end - start + 1, ...reversed);
  }
  const runAt = new Map<number, Run>();
  for (const run of runs) for (let i = run.start; i < run.end; i++) runAt.set(i, run);
  const visual: Run[] = [];
  const seen = new Set<Run>();
  for (const index of order) {
    const run = runAt.get(index);
    if (run && !seen.has(run)) { seen.add(run); visual.push(run); }
  }
  return { text: clean, runs: visual };
}

/** Render variable-length, multilingual fields without clipping or replacing Indian scripts. */
export function renderMultilingualPdf(input: {
  title: string; reference: string; sections: PdfSection[]; photo?: Buffer;
}): Promise<Buffer> {
  return new Promise((resolvePdf, reject) => {
    const doc = new PDFDocument({ autoFirstPage: false, size: 'A4', margin: 0, pdfVersion: '1.4',
      info: { Title: input.title, Author: 'DrivX' } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)));
    doc.on('error', reject);
    let page = 0;
    let y = 0;
    const left = 40, right = 555, bottom = 785;
    const ink = '#172033', muted = '#536077', blue = '#2563eb', line = '#d9dfeb';
    for (const font of fonts) doc.registerFont(font, fontPath(font));

    function measure(value: string, size: number): number {
      return logicalRuns(value).runs.reduce((sum, run) =>
        sum + doc.font(run.font).fontSize(size).widthOfString(run.text), 0);
    }
    function paint(value: string, x: number, top: number, size: number, color: string): void {
      let cursor = x;
      // Shaped glyphs may be reordered. Preserve the logical text for copy, search and assistive readers.
      doc.markContent('Span', { actual: value });
      for (const run of logicalRuns(value).runs) {
        doc.font(run.font).fontSize(size).fillColor(color);
        doc.text(run.text, cursor, top + size, { lineBreak: false, baseline: 'alphabetic' });
        cursor += doc.widthOfString(run.text);
      }
      doc.endMarkedContent();
    }
    function wrapped(value: string, width: number, size: number): string[] {
      const normalized = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').normalize('NFC');
      if (normalized.length > 12000) throw new Error('PDF field exceeds the supported length.');
      const lines: string[] = [];
      let current = '';
      for (const { segment } of words.segment(normalized)) {
        if (!current && /^\s+$/u.test(segment)) continue;
        if (measure(current + segment, size) <= width) { current += segment; continue; }
        if (current.trim()) { lines.push(current.trimEnd()); current = ''; }
        if (/^\s+$/u.test(segment)) continue;
        for (const part of graphemes.segment(segment)) {
          if (current && measure(current + part.segment, size) > width) { lines.push(current); current = ''; }
          current += part.segment;
        }
      }
      if (current.trim() || !lines.length) lines.push(current.trimEnd());
      return lines;
    }
    function footer(): void {
      doc.save().strokeColor(line).lineWidth(0.7).moveTo(left, 800).lineTo(right, 800).stroke().restore();
      paint(`DrivX Support  |  ${CUSTOMER_CARE_CONTACTS.email}`, left, 810, 7, muted);
      paint(`Page ${page}`, 510, 810, 7, muted);
    }
    function newPage(): void {
      if (page) footer();
      doc.addPage(); page++;
      if (page > 40) throw new Error('PDF exceeds the supported page count.');
      doc.rect(0, 0, 595, 842).fill('#f6f4ef');
      doc.image(logoPath, left, 27, { fit: [136, 35] });
      paint(page === 1 ? input.title : 'Document continued', left, 79, 17, ink);
      y = 112;
      if (page === 1 && input.photo) {
        try { doc.image(input.photo, 490, 72, { fit: [55, 35], align: 'center', valign: 'center' }); } catch { /* optional photo */ }
      }
    }
    function space(height: number): void { if (y + height > bottom) newPage(); }

    try {
      newPage();
      for (const part of wrapped(`Booking reference  |  ${input.reference}`, right - left, 9)) {
        space(15); paint(part, left, y, 9, muted); y += 15;
      }
      y += 12;
      for (const section of input.sections) {
        if (!section.rows.length) continue;
        space(42);
        doc.roundedRect(left, y, right - left, 23, 5).fill(blue);
        paint(section.title.toUpperCase(), left + 10, y + 5, 9, '#ffffff');
        y += 30;
        for (const row of section.rows) {
          const labels = wrapped(row.label, 170, 8.5);
          const values = wrapped(row.value, 322, 9.5);
          const count = Math.max(labels.length, values.length);
          for (let index = 0; index < count; index++) {
            space(16);
            if (labels[index]) paint(labels[index]!, left + 8, y, 8.5, muted);
            if (values[index]) paint(values[index]!, left + 185, y, 9.5, ink);
            y += 16;
          }
          doc.strokeColor(line).lineWidth(0.4).moveTo(left + 8, y + 1).lineTo(right - 8, y + 1).stroke();
          y += 7;
        }
        y += 10;
      }
      footer(); doc.end();
    } catch (error) { reject(error); doc.destroy(); }
  });
}
