/** Verify embedded fonts, logical text and pagination without sending any messages. Build Functions first. */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { needsMultilingualLayout, renderMultilingualPdf } = require('../functions/lib/lib/multilingualPdf.js');
assert.equal(needsMultilingualLayout(['Gurugram', 'INR 100.00']), false);
assert.equal(needsMultilingualLayout(['अमित चौहान']), true);
assert.equal(needsMultilingualLayout(['A'.repeat(100)]), true);

const sample = ['अमित चौहान', 'सेक्टर 56, गुरुग्राम, हरियाणा', 'কলকাতা', 'અમદાવાદ',
  'ਚੰਡੀਗੜ੍ਹ', 'சென்னை', 'హైదరాబాద్', 'ಬೆಂಗಳೂರು', 'കൊച്ചി', 'ଭୁବନେଶ୍ୱର', 'لاہور 123, Delhi', 'José François'];
const pdf = await renderMultilingualPdf({
  title: 'CUSTOMER TRIP INVOICE', reference: 'DRX-UNICODE-TEST',
  sections: [{ title: 'Trip details', rows: [
    ...sample.map((value, index) => ({ label: `Field ${index + 1}`, value })),
    { label: 'Long address', value: 'गुरुग्राम, हरियाणा, '.repeat(250) },
    { label: 'Total', value: 'INR 1050.00' },
  ] }],
});
assert.equal(pdf.subarray(0, 8).toString('ascii'), '%PDF-1.4');
const raw = pdf.toString('latin1');
assert.match(raw, /\/FontFile2\b/, 'font programs are embedded');
assert.match(raw, /\/ToUnicode\b/, 'fonts have Unicode maps');
assert.ok((raw.match(/\/Type \/Page\b/g) ?? []).length > 1, 'long fields paginate');
const streams = [];
for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
  const data = Buffer.from(match[1], 'latin1');
  try { streams.push(inflateSync(data).toString('latin1')); } catch { streams.push(match[1]); }
}
assert.ok(streams.some((stream) => stream.includes('/ActualText')), 'logical text is marked for copying and accessibility');
assert.ok(!streams.some((stream) => stream.includes('/ActualText (????')), 'text is not replaced with question marks');
console.log('Multilingual PDF fonts, logical text and pagination passed.');
