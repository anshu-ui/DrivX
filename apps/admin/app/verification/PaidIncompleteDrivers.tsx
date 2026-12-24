import { useCallback, useEffect, useState } from 'react';
import { collection, collectionGroup, doc, onSnapshot, query, where } from 'firebase/firestore';
import { COLLECTIONS, DOCUMENT_LABELS, formatINR, ONBOARDING_FEE, SUBCOLLECTIONS } from '@drivx/domain';
import { toEpochMs } from '@drivx/firebase-client';
import { firebaseClients } from '../../lib/firebase';
import { describe, stamp } from '../../lib/staff-session';
import { incompleteOnboardingDocuments } from '../../lib/paid-onboarding';

type Candidate = { uid: string; paidPaise: number; paidAtMs: number | null };
type Check = 'loading' | 'complete' | 'incomplete' | 'error';
type Profile = { name: string; phone: string };

function PaidDriver({ candidate, selected, onSelect, onStatus }: {
  candidate: Candidate;
  selected: boolean;
  onSelect: (uid: string) => void;
  onStatus: (uid: string, status: Check) => void;
}) {
  const { uid } = candidate;
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [documents, setDocuments] = useState<Map<string, Record<string, unknown>> | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const db = firebaseClients().firestore;
    const stopProfile = onSnapshot(doc(db, COLLECTIONS.driverProfiles, uid), (snap) => {
      const data = snap.data();
      setProfile(data ? {
        name: typeof data.fullName === 'string' && data.fullName.trim() ? data.fullName : 'No name on file',
        phone: typeof data.phoneE164 === 'string' ? data.phoneE164 : '',
      } : null);
    }, (err) => setError(describe(err)));
    const stopDocuments = onSnapshot(collection(db, COLLECTIONS.driverProfiles, uid, SUBCOLLECTIONS.driverDocuments),
      (snap) => setDocuments(new Map(snap.docs.map((row) => [row.id, row.data()]))),
      (err) => setError(describe(err)));
    return () => { stopProfile(); stopDocuments(); };
  }, [uid]);

  const missing = documents ? incompleteOnboardingDocuments(documents) : [];
  const status: Check = error || profile === null ? 'error'
    : profile === undefined || documents === undefined ? 'loading'
    : missing.length ? 'incomplete' : 'complete';
  useEffect(() => { onStatus(uid, status); }, [uid, status, onStatus]);

  if (status === 'error') return <li className="rounded-control border border-line p-3 text-sm text-badge-danger">
    Could not check driver {uid}: {error ?? 'Profile not found.'}
  </li>;
  if (status !== 'incomplete' || !profile) return null;
  const phone = /^\+[1-9]\d{7,14}$/.test(profile.phone) ? profile.phone : null;
  return <li className={`rounded-card border p-4 ${selected ? 'border-line-focus bg-accent-soft' : 'border-line bg-surface'}`}>
    <p className="font-semibold text-ink">{profile.name}</p>
    <p className="mt-1 font-mono text-sm text-ink-muted">{profile.phone || 'No phone on file'}</p>
    <p className="mt-2 text-sm text-badge-success">Paid · {formatINR(candidate.paidPaise)}
      {candidate.paidAtMs ? ` · ${stamp(candidate.paidAtMs)}` : ''}</p>
    <p className="mt-2 text-sm text-ink-muted">Needs attention</p>
    <ul className="mt-1 text-sm text-ink">
      {missing.map((type) => <li key={type}>• {DOCUMENT_LABELS[type]}</li>)}
    </ul>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" onClick={() => onSelect(uid)} className="rounded-control bg-accent px-3 py-2 text-sm font-semibold text-white">Review</button>
      {phone ? <>
        <a href={`tel:${phone}`} className="rounded-control border border-line px-3 py-2 text-sm font-semibold">Call</a>
        <a href={`https://wa.me/${phone.slice(1)}`} target="_blank" rel="noreferrer" className="rounded-control border border-line px-3 py-2 text-sm font-semibold">WhatsApp</a>
      </> : null}
    </div>
  </li>;
}

/** Paid onboarding fees whose required uploads are still missing or need replacement. */
export default function PaidIncompleteDrivers({ selectedUid, onSelect }: {
  selectedUid: string | null;
  onSelect: (uid: string) => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const db = firebaseClients().firestore;
    return onSnapshot(query(collectionGroup(db, SUBCOLLECTIONS.driverDues), where('kind', '==', ONBOARDING_FEE.kind)),
      (snap) => {
        const paid = snap.docs.flatMap((row): Candidate[] => {
          const profileRef = row.ref.parent.parent;
          const data = row.data();
          if (row.id !== ONBOARDING_FEE.dueId || profileRef?.parent.id !== COLLECTIONS.driverProfiles || data.status !== 'paid') return [];
          return [{ uid: profileRef.id, paidPaise: Number(data.totalPaise ?? 0), paidAtMs: toEpochMs(data.recordedAtMs) }];
        });
        const ids = new Set(paid.map((row) => row.uid));
        setChecks((current) => Object.fromEntries(Object.entries(current).filter(([uid]) => ids.has(uid))));
        setCandidates(paid);
      },
      (err) => setError(describe(err)));
  }, [revision]);

  const updateCheck = useCallback((uid: string, status: Check) => {
    setChecks((current) => current[uid] === status ? current : { ...current, [uid]: status });
  }, []);
  const count = (candidates ?? []).filter(({ uid }) => checks[uid] === 'incomplete').length;
  const checking = candidates === null || candidates.some(({ uid }) => !checks[uid] || checks[uid] === 'loading');
  const failed = (candidates ?? []).some(({ uid }) => checks[uid] === 'error');
  function retry() {
    setCandidates(null);
    setChecks({});
    setError(null);
    setRevision((value) => value + 1);
  }

  return <section className="mb-6 rounded-card border border-line bg-surface p-5 shadow-card" aria-labelledby="paid-incomplete-heading">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="paid-incomplete-heading" className="text-lg font-semibold text-ink">Paid · documents incomplete {checking ? '' : `(${count})`}</h2>
        <p className="mt-1 text-sm text-ink-muted">Onboarding fee paid. Contact drivers to finish missing or rejected documents.</p>
      </div>
      <button type="button" onClick={retry} className="rounded-control border border-line px-3 py-2 text-sm font-semibold">Refresh</button>
    </div>
    {error ? <p role="alert" className="mt-3 text-sm text-badge-danger">Could not load paid applicants: {error}</p> : null}
    {!error && checking ? <p role="status" className="mt-3 text-sm text-ink-muted">Checking paid applicants…</p> : null}
    {!error && !checking && !count && !failed ? <p className="mt-3 text-sm text-ink-muted">No paid applicants have incomplete documents.</p> : null}
    {failed ? <p role="alert" className="mt-3 text-sm text-badge-danger">Some applicants could not be checked. Refresh to retry.</p> : null}
    <ul className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {(candidates ?? []).map((candidate) => <PaidDriver key={`${revision}-${candidate.uid}`} candidate={candidate}
        selected={selectedUid === candidate.uid} onSelect={onSelect} onStatus={updateCheck} />)}
    </ul>
  </section>;
}
