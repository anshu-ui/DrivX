import { DRIVER_REQUIRED_DOCUMENT_TYPES, driverDocumentNeedsBack, type DocumentType } from '@drivx/domain';

/** Documents still requiring action from a paid applicant. */
export function incompleteOnboardingDocuments(documents: ReadonlyMap<string, Record<string, unknown>>): DocumentType[] {
  const hasPath = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
  return DRIVER_REQUIRED_DOCUMENT_TYPES.filter((type) => {
    const document = documents.get(type);
    if (!document || !['pending_review', 'approved', 'expiring_soon'].includes(String(document.status))) return true;
    return !hasPath(document.storagePath) || (driverDocumentNeedsBack(type) && !hasPath(document.backStoragePath));
  });
}
