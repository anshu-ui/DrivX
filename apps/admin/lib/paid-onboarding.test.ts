import { describe, expect, it } from 'vitest';
import { DRIVER_REQUIRED_DOCUMENT_TYPES, driverDocumentNeedsBack } from '@drivx/domain';
import { incompleteOnboardingDocuments } from './paid-onboarding';

function completeDocuments() {
  return new Map<string, Record<string, unknown>>(DRIVER_REQUIRED_DOCUMENT_TYPES.map((type) => [type, {
    status: 'pending_review',
    storagePath: `drivers/test/${type}`,
    ...(driverDocumentNeedsBack(type) ? { backStoragePath: `drivers/test/${type}_back` } : {}),
  }]));
}

describe('paid onboarding document checklist', () => {
  it('lists all required documents when nothing was uploaded', () => {
    expect(incompleteOnboardingDocuments(new Map())).toEqual([...DRIVER_REQUIRED_DOCUMENT_TYPES]);
  });

  it('accepts uploaded documents awaiting review or already approved', () => {
    const documents = completeDocuments();
    documents.get('pan_card')!.status = 'approved';
    expect(incompleteOnboardingDocuments(documents)).toEqual([]);
  });

  it('flags missing reverse photos, rejected documents and expired documents', () => {
    const documents = completeDocuments();
    delete documents.get('pan_card')!.backStoragePath;
    documents.get('photo_id')!.status = 'rejected';
    documents.get('driving_licence')!.status = 'expired';
    expect(incompleteOnboardingDocuments(documents)).toEqual(['photo_id', 'driving_licence', 'pan_card']);
  });

  it('requires a non-empty front image path even when a record exists', () => {
    const documents = completeDocuments();
    documents.get('driver_photograph')!.storagePath = '  ';
    expect(incompleteOnboardingDocuments(documents)).toEqual(['driver_photograph']);
  });
});
