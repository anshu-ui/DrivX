import { FieldPath } from 'firebase-admin/firestore';
import { z } from 'zod';
import { db } from '../lib/admin';
import { parseInput } from '../lib/errors';
import { requireAdminCaller, type Caller } from '../lib/guards';

const inputSchema = z.object({
  query: z.string().trim().min(2).max(100),
  cursor: z.string().min(1).max(128).regex(/^[^/]+$/).optional(),
});

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const searchable = (value: string) => value.normalize('NFKC').toLocaleLowerCase('en-IN').trim();

/** Search all driver profiles, including accounts outside the first page shown in the console. */
export async function searchAdminDriversForCaller(caller: Caller, raw: unknown) {
  requireAdminCaller(caller);
  const input = parseInput(inputSchema, raw);
  const term = searchable(input.query);
  const phoneDigits = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, '') : '';
  const exactPhone = phoneDigits.length === 10 ? `+91${phoneDigits}`
    : phoneDigits.length === 12 && phoneDigits.startsWith('91') ? `+${phoneDigits}` : null;
  const words = term.split(/\s+/).filter(Boolean);
  const matches: Record<string, string | null>[] = [];
  let cursor = input.cursor;

  // Bound each request. The cursor allows the console to continue searching larger collections.
  for (let scanned = 0; scanned < 1000; scanned += 200) {
    let page: FirebaseFirestore.Query = db().collection('driverProfiles');
    if (exactPhone) page = page.where('phoneE164', '==', exactPhone);
    page = page.orderBy(FieldPath.documentId()).limit(200);
    if (cursor) page = page.startAfter(cursor);
    const snapshot = await page.get();
    for (const row of snapshot.docs) {
      const data = row.data();
      const phone = text(data.phoneE164);
      const fields = searchable([row.id, data.driverId, data.fullName, data.email, phone].map(text).join(' '));
      const found = phoneDigits ? phone.replace(/\D/g, '').includes(phoneDigits) : words.every((word) => fields.includes(word));
      cursor = row.id;
      if (!found) continue;
      matches.push({
        uid: row.id, fullName: text(data.fullName) || 'No name on file', phoneE164: phone || '—',
        email: text(data.email) || null, driverId: text(data.driverId) || null,
        verificationStatus: text(data.verificationStatus) || 'not_started',
        accountStatus: data.accountStatus === 'suspended' ? 'suspended' : 'active',
      });
      if (matches.length === 50) return { items: matches, nextCursor: cursor };
    }
    if (snapshot.size < 200) return { items: matches, nextCursor: null };
  }
  return { items: matches, nextCursor: cursor ?? null };
}
