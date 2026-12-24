import { onRequest } from 'firebase-functions/v2/https';
import { HttpsError } from 'firebase-functions/v2/https';
import { authAdmin } from '../lib/admin';
import { CALLABLE_OPTIONS, CASHFREE_APP_ID, CASHFREE_SECRET_KEY, GEMINI_API_KEY } from '../lib/config';
import { callerFromVerifiedToken, requireAdminCaller, requireCustomerCaller, requireDriverCaller, requireDriverForNewWorkCaller, requireStaffCaller, requireVerifiedDriverCaller } from '../lib/guards';
import { acceptDutyTermsForCaller } from './duty';
import { publishCustomerLocationForCaller, publishDriverLocationForCaller, respondToAssignmentForCaller, setAvailabilityForCaller, startTripApproachForCaller } from './dispatch';
import { cancelBookingForCaller, previewCouponForCaller, registerDeviceTokenForCaller, unregisterDeviceTokenForCaller } from './bookings';
import { confirmArrivalForCaller, customerContactForAssignedDriverCaller, tripCodesForCustomer, verifyTripOtpForCaller } from './trip';
import { rateTripForCaller } from './ratings';
import { resolvePlaceForCaller, reverseGeocodeForCaller, searchPlacesForCaller } from './places';
import { claimDriverReferralCodeForCaller, claimReferralCodeForCaller, getRewardsForCaller, manageRewardsAdminForCaller, requestDriverRewardPayoutForCaller } from './rewards';
import { createTripTrackingShareForCaller, readPublicTripTracking, trackingSharePage } from './tripTrackingShare';
import { manageAdminAnnouncementsForCaller, generateAdminAnnouncementForCaller } from './adminAnnouncements';
import { manageAdminCustomersForCaller } from './adminCustomers';
import { searchAdminDriversForCaller } from './adminDriverSearch';
import { askAppSupportForCaller } from './whatsappProcessor';
import { replySupportTicketForCaller } from './supportTickets';
import { getAdminDriverEarningsReportForCaller, getDriverEarningsSummaryForCaller } from './driverEarnings';
import { getTripInvoiceArchiveForCaller, getTripInvoiceDownloadUrlForCaller } from '../lib/tripInvoices';
import { requestAccountDeletionForCaller } from './accountDeletion';
import { manageBusinessAccountForCaller, manageBusinessMemberForCaller, listBusinessAccountsForCaller, getMyBusinessAccountForCaller, getBusinessStatementForCaller } from './businessAccounts';
import { releaseTripForBackupForCaller, adminReleaseTripForBackupForCaller, getBackupDispatchForCaller, saveBackupPolicyForCaller } from './backupDispatch';
import { markTripStopReachedForCaller } from './tripStops';
import { previewTripChangeForCaller, respondTripChangeForCaller, manageTripTemplateForCaller,
  getTripTemplatesForCaller, getDriverDutyCalendarForCaller, suggestTripPickupTimesForCaller } from './tripChanges';
import { submitTripConditionForCaller, getTripConditionForCaller, getTripConditionPhotoForCaller } from './tripCondition';
import { getOperationsMonitorForCaller } from './adminOperations';
import { getSignalFeedbackForCaller, listOperationsSignalsForCaller, reviewOperationsSignalForCaller } from './operationsSignals';
import {
  getServiceQualityForCaller, getDemandForecastForCaller, inspectFareForCaller, listFareReviewsForCaller,
  saveFareReviewForCaller, getSystemHealthForCaller, runSystemHealthForCaller,
} from './serviceInsights';
import {
  getBookingConversionForCaller, getDemandMapForCaller, getEarningGoalForCaller,
  getPaymentRecoveryForCaller, refreshPaymentRecoveryForCaller, setEarningGoalForCaller,
  trackBookingFunnelForCaller,
} from './insights';

const handlers = {
  verifyTripOtp: (uid: string, claims: Record<string, unknown>, data: unknown) =>
    verifyTripOtpForCaller(requireDriverCaller(callerFromVerifiedToken(uid, claims)), data),
  confirmArrival: (uid: string, claims: Record<string, unknown>, data: unknown) =>
    confirmArrivalForCaller(callerFromVerifiedToken(uid, claims), data),
  listOperationsSignals: (uid: string, claims: Record<string, unknown>) => listOperationsSignalsForCaller(callerFromVerifiedToken(uid, claims)),
  getSignalFeedback: (uid: string, claims: Record<string, unknown>, data: unknown) => getSignalFeedbackForCaller(callerFromVerifiedToken(uid, claims), data),
  reviewOperationsSignal: (uid: string, claims: Record<string, unknown>, data: unknown) => reviewOperationsSignalForCaller(callerFromVerifiedToken(uid, claims), data),
  suggestTripPickupTimes: (uid: string, claims: Record<string, unknown>, data: unknown) => suggestTripPickupTimesForCaller(callerFromVerifiedToken(uid, claims), data),
  previewTripChange: (uid: string, claims: Record<string, unknown>, data: unknown) => previewTripChangeForCaller(callerFromVerifiedToken(uid, claims), data),
  respondTripChange: (uid: string, claims: Record<string, unknown>, data: unknown) => respondTripChangeForCaller(callerFromVerifiedToken(uid, claims), data),
  manageTripTemplate: (uid: string, claims: Record<string, unknown>, data: unknown) => manageTripTemplateForCaller(callerFromVerifiedToken(uid, claims), data),
  getTripTemplates: (uid: string, claims: Record<string, unknown>) => getTripTemplatesForCaller(callerFromVerifiedToken(uid, claims)),
  getDriverDutyCalendar: (uid: string, claims: Record<string, unknown>) => getDriverDutyCalendarForCaller(callerFromVerifiedToken(uid, claims)),
  markTripStopReached: (uid: string, claims: Record<string, unknown>, data: unknown) => markTripStopReachedForCaller(callerFromVerifiedToken(uid, claims), data),
  submitTripCondition: (uid: string, claims: Record<string, unknown>, data: unknown) => submitTripConditionForCaller(callerFromVerifiedToken(uid, claims), data),
  getTripCondition: (uid: string, claims: Record<string, unknown>, data: unknown) => getTripConditionForCaller(callerFromVerifiedToken(uid, claims), data),
  getTripConditionPhoto: (uid: string, claims: Record<string, unknown>, data: unknown) => getTripConditionPhotoForCaller(callerFromVerifiedToken(uid, claims), data),
  releaseTripForBackup: (uid: string, claims: Record<string, unknown>, data: unknown) => releaseTripForBackupForCaller(callerFromVerifiedToken(uid, claims), data),
  adminReleaseTripForBackup: (uid: string, claims: Record<string, unknown>, data: unknown) => adminReleaseTripForBackupForCaller(callerFromVerifiedToken(uid, claims), data),
  getBackupDispatch: (uid: string, claims: Record<string, unknown>) => getBackupDispatchForCaller(callerFromVerifiedToken(uid, claims)),
  saveBackupPolicy: (uid: string, claims: Record<string, unknown>, data: unknown) => saveBackupPolicyForCaller(callerFromVerifiedToken(uid, claims), data),
  manageBusinessAccount: (uid: string, claims: Record<string, unknown>, data: unknown) => manageBusinessAccountForCaller(callerFromVerifiedToken(uid, claims), data),
  manageBusinessMember: (uid: string, claims: Record<string, unknown>, data: unknown) => manageBusinessMemberForCaller(callerFromVerifiedToken(uid, claims), data),
  listBusinessAccounts: (uid: string, claims: Record<string, unknown>) => listBusinessAccountsForCaller(callerFromVerifiedToken(uid, claims)),
  getMyBusinessAccount: (uid: string, claims: Record<string, unknown>) => getMyBusinessAccountForCaller(callerFromVerifiedToken(uid, claims)),
  getBusinessStatement: (uid: string, claims: Record<string, unknown>, data: unknown) => getBusinessStatementForCaller(callerFromVerifiedToken(uid, claims), data),
  getServiceQuality: (uid: string, claims: Record<string, unknown>) => getServiceQualityForCaller(callerFromVerifiedToken(uid, claims)),
  getDemandForecast: (uid: string, claims: Record<string, unknown>) => getDemandForecastForCaller(callerFromVerifiedToken(uid, claims)),
  inspectFare: (uid: string, claims: Record<string, unknown>, data: unknown) => inspectFareForCaller(callerFromVerifiedToken(uid, claims), data),
  listFareReviews: (uid: string, claims: Record<string, unknown>) => listFareReviewsForCaller(callerFromVerifiedToken(uid, claims)),
  saveFareReview: (uid: string, claims: Record<string, unknown>, data: unknown) => saveFareReviewForCaller(callerFromVerifiedToken(uid, claims), data),
  getSystemHealth: (uid: string, claims: Record<string, unknown>) => getSystemHealthForCaller(callerFromVerifiedToken(uid, claims)),
  runSystemHealth: (uid: string, claims: Record<string, unknown>) => runSystemHealthForCaller(callerFromVerifiedToken(uid, claims)),
  trackBookingFunnel: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    trackBookingFunnelForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  getBookingConversion: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getBookingConversionForCaller(requireStaffCaller(callerFromVerifiedToken(uid, claims)), data),
  getDemandMap: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getDemandMapForCaller(requireStaffCaller(callerFromVerifiedToken(uid, claims)), data),
  getPaymentRecovery: async (uid: string, claims: Record<string, unknown>) =>
    getPaymentRecoveryForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims))),
  refreshPaymentRecovery: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    refreshPaymentRecoveryForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  getEarningGoal: async (uid: string, claims: Record<string, unknown>) =>
    getEarningGoalForCaller(requireDriverCaller(callerFromVerifiedToken(uid, claims))),
  setEarningGoal: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    setEarningGoalForCaller(requireDriverCaller(callerFromVerifiedToken(uid, claims)), data),
  acceptDutyTerms: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    acceptDutyTermsForCaller(callerFromVerifiedToken(uid, claims), data),
  setAvailability: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    setAvailabilityForCaller(callerFromVerifiedToken(uid, claims), data),
  publishDriverLocation: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    publishDriverLocationForCaller(callerFromVerifiedToken(uid, claims), data),
  publishCustomerLocation: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    publishCustomerLocationForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  respondToAssignment: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    respondToAssignmentForCaller(await requireDriverForNewWorkCaller(requireVerifiedDriverCaller(callerFromVerifiedToken(uid, claims))), data),
  startTripApproach: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    startTripApproachForCaller(requireVerifiedDriverCaller(callerFromVerifiedToken(uid, claims)), data),
  cancelBooking: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    cancelBookingForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  previewCoupon: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    previewCouponForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  tripCodes: async (uid: string, _claims: Record<string, unknown>, data: unknown) =>
    tripCodesForCustomer(uid, data),
  customerContactForAssignedDriver: async (uid: string, _claims: Record<string, unknown>, data: unknown) =>
    customerContactForAssignedDriverCaller(uid, data),
  rateTrip: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    rateTripForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  searchPlaces: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    searchPlacesForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  resolvePlace: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    resolvePlaceForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  reverseGeocode: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    reverseGeocodeForCaller(requireCustomerCaller(callerFromVerifiedToken(uid, claims)), data),
  registerDeviceToken: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    registerDeviceTokenForCaller(callerFromVerifiedToken(uid, claims), data),
  unregisterDeviceToken: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    unregisterDeviceTokenForCaller(callerFromVerifiedToken(uid, claims), data),
  getRewards: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getRewardsForCaller(callerFromVerifiedToken(uid, claims), data),
  claimReferralCode: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    claimReferralCodeForCaller(callerFromVerifiedToken(uid, claims), data),
  claimDriverReferralCode: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    claimDriverReferralCodeForCaller(callerFromVerifiedToken(uid, claims), data),
  manageRewardsAdmin: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    manageRewardsAdminForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  manageAdminCustomers: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    manageAdminCustomersForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  searchAdminDrivers: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    searchAdminDriversForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  generateAdminAnnouncement: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    generateAdminAnnouncementForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  manageAdminAnnouncements: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    manageAdminAnnouncementsForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  askAppSupport: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    askAppSupportForCaller(callerFromVerifiedToken(uid, claims), data),
  replySupportTicket: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    replySupportTicketForCaller(callerFromVerifiedToken(uid, claims), data),
  requestDriverRewardPayout: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    requestDriverRewardPayoutForCaller(requireDriverCaller(callerFromVerifiedToken(uid, claims)), data),
  getDriverEarningsSummary: async (uid: string, claims: Record<string, unknown>) =>
    getDriverEarningsSummaryForCaller(requireDriverCaller(callerFromVerifiedToken(uid, claims))),
  getAdminDriverEarningsReport: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getAdminDriverEarningsReportForCaller(requireAdminCaller(callerFromVerifiedToken(uid, claims)), data),
  getOperationsMonitor: async (uid: string, claims: Record<string, unknown>) =>
    getOperationsMonitorForCaller(requireStaffCaller(callerFromVerifiedToken(uid, claims))),
  getTripInvoiceDownloadUrl: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getTripInvoiceDownloadUrlForCaller(callerFromVerifiedToken(uid, claims), data),
  getTripInvoiceArchive: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    getTripInvoiceArchiveForCaller(callerFromVerifiedToken(uid, claims), data),
  requestAccountDeletion: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    requestAccountDeletionForCaller(callerFromVerifiedToken(uid, claims), data, claims),
  createTripTrackingShare: async (uid: string, claims: Record<string, unknown>, data: unknown) =>
    createTripTrackingShareForCaller(callerFromVerifiedToken(uid, claims), data),
};

const customerActions = new Set([
  'getMyBusinessAccount',
  'trackBookingFunnel',
  'cancelBooking', 'previewCoupon', 'tripCodes', 'publishCustomerLocation', 'rateTrip',
  'searchPlaces', 'resolvePlace', 'reverseGeocode', 'claimReferralCode',
]);
const driverActions = new Set(['markTripStopReached','submitTripCondition', 'releaseTripForBackup', 'claimDriverReferralCode', 'requestDriverRewardPayout', 'getDriverEarningsSummary', 'getEarningGoal', 'setEarningGoal']);
const adminActions = new Set(['reviewOperationsSignal', 'manageAdminCustomers', 'searchAdminDrivers', 'generateAdminAnnouncement', 'adminReleaseTripForBackup', 'getBackupDispatch', 'saveBackupPolicy', 'manageBusinessAccount', 'manageBusinessMember', 'listBusinessAccounts', 'getBusinessStatement', 'saveFareReview', 'runSystemHealth', 'manageRewardsAdmin', 'manageAdminAnnouncements', 'getAdminDriverEarningsReport', 'getPaymentRecovery', 'refreshPaymentRecovery']);
const staffActions = new Set(['listOperationsSignals', 'getSignalFeedback', 'getServiceQuality', 'getDemandForecast', 'inspectFare', 'listFareReviews', 'getSystemHealth', 'getOperationsMonitor', 'getBookingConversion', 'getDemandMap']);
// Device-token operations need a valid Firebase identity but are available to
// both customer and driver accounts. Helpers scope writes to that token's uid.
const selfServiceActions = new Set(['suggestTripPickupTimes', 'previewTripChange', 'respondTripChange', 'manageTripTemplate', 'getTripTemplates', 'getDriverDutyCalendar', 'getTripCondition', 'getTripConditionPhoto', 'registerDeviceToken', 'unregisterDeviceToken', 'createTripTrackingShare', 'getTripInvoiceDownloadUrl', 'getTripInvoiceArchive', 'askAppSupport', 'replySupportTicket', 'requestAccountDeletion']);

const httpStatus: Record<string, number> = {
  'invalid-argument': 400,
  'unauthenticated': 401,
  'permission-denied': 403,
  'not-found': 404,
  'already-exists': 409,
  'failed-precondition': 412,
  'resource-exhausted': 429,
  'unimplemented': 501,
  'unavailable': 503,
  'deadline-exceeded': 504,
};

/**
 * Narrow web gateway for callable actions blocked by the private Cloud Run
 * invoker policy. This is the only public-invoker service; every request still
 * needs a valid Firebase ID token and an action-specific role.
 */
export const driverGateway = onRequest(
  {
    region: CALLABLE_OPTIONS.region,
    memory: CALLABLE_OPTIONS.memory,
    // Keep this shared gateway within the regional CPU quota. Six fractional
    // instances allow live-location requests to scale beyond a single slot.
    cpu: CALLABLE_OPTIONS.cpu,
    maxInstances: 6,
    timeoutSeconds: CALLABLE_OPTIONS.timeoutSeconds,
    cors: CALLABLE_OPTIONS.cors,
    invoker: 'public',
    secrets: [GEMINI_API_KEY, CASHFREE_APP_ID, CASHFREE_SECRET_KEY],
  },
  async (request, response) => {
    // The public share page and its narrowly scoped location poll use an
    // unguessable 256-bit token. The bearer never appears in paths or logs.
    const forwardedPaths = [
      request.path,
      request.originalUrl,
      request.url,
      request.get('x-forwarded-uri'),
      request.get('x-original-url'),
    ].filter((value): value is string => typeof value === 'string' && value.length > 0);
    const isShareRoute = forwardedPaths.some((value) => {
      try { return new URL(value, 'https://drivx.in').pathname.replace(/\/$/, '').endsWith('/tripTrackingShare'); }
      catch { return value.split(/[?#]/)[0]?.replace(/\/$/, '').endsWith('/tripTrackingShare') ?? false; }
    });
    if (isShareRoute && request.method === 'GET') {
      response
        .set('Content-Type', 'text/html; charset=utf-8')
        .set('Cache-Control', 'no-store, max-age=0')
        .set('Referrer-Policy', 'no-referrer')
        .set('X-Content-Type-Options', 'nosniff')
        .set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline' https://unpkg.com; script-src 'unsafe-inline' https://unpkg.com; img-src data: https://*.tile.openstreetmap.org; connect-src 'self'; font-src https://unpkg.com; base-uri 'none'; frame-ancestors 'none'")
        .status(200)
        .send(trackingSharePage());
      return;
    }
    if (isShareRoute && request.method === 'POST') {
      try {
        const body = request.body as { data?: unknown } | undefined;
        const result = await readPublicTripTracking(body?.data);
        response.set('Cache-Control', 'no-store, max-age=0').set('Referrer-Policy', 'no-referrer').status(200).json({ result });
      } catch {
        // Do not reveal whether a token was malformed, expired, or absent.
        response.set('Cache-Control', 'no-store, max-age=0').status(200).json({ result: { active: false, reason: 'This share link is invalid or has expired.' } });
      }
      return;
    }
    if (request.method !== 'POST') {
      response.set('Allow', 'POST, OPTIONS').status(405).json({ error: { status: 'INVALID_ARGUMENT', message: 'POST required.' } });
      return;
    }

    // Hosting may expose the original callable path on different URL fields
    // depending on whether the request arrived through a rewrite or directly.
    // Find the known action in any forwarded path instead of assuming path's
    // final segment survived the proxy unchanged.
    const actionNames = Object.keys(handlers);
    const pathSegments = forwardedPaths.flatMap((value) => {
      try {
        return new URL(value, 'https://drivx.in').pathname.split('/').filter(Boolean);
      } catch {
        return value.split(/[/?#]/).filter(Boolean);
      }
    });
    const functionName = pathSegments.find((segment) => actionNames.includes(decodeURIComponent(segment))) ?? '';
    const handler = handlers[functionName as keyof typeof handlers];
    if (!handler) {
      console.warn(JSON.stringify({ level: 'warning', module: 'driverGateway', outcome: 'unknown_action', paths: forwardedPaths }));
      response.status(404).json({ error: { status: 'NOT_FOUND', message: 'Unknown driver action.' } });
      return;
    }

    const authorization = request.get('authorization') ?? '';
    const tokenMatch = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!tokenMatch) {
      response.status(401).json({ error: { status: 'UNAUTHENTICATED', message: 'Sign-in required.' } });
      return;
    }

    try {
      const decoded = await authAdmin().verifyIdToken(tokenMatch[1]!, true);
      const caller = callerFromVerifiedToken(decoded.uid, decoded as Record<string, unknown>);
      if (customerActions.has(functionName)) requireCustomerCaller(caller);
      else if (driverActions.has(functionName)) requireDriverCaller(caller);
      else if (adminActions.has(functionName)) requireAdminCaller(caller);
      else if (staffActions.has(functionName)) requireStaffCaller(caller);
      else if (functionName !== 'getRewards' && !selfServiceActions.has(functionName)) requireDriverCaller(caller);
      if (functionName === 'publishDriverLocation' || functionName === 'respondToAssignment') requireVerifiedDriverCaller(caller);

      const payload = request.body as { data?: unknown } | undefined;
      const result = await handler(decoded.uid, decoded as Record<string, unknown>, payload?.data);
      response.status(200).json({ result });
    } catch (error) {
      if (error instanceof HttpsError) {
        const status = httpStatus[error.code] ?? 500;
        response.status(status).json({
          error: {
            status: error.code.replace(/-/g, '_').toUpperCase(),
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        });
        return;
      }
      // Token parsing failures are deliberately indistinguishable to callers.
      if (error instanceof Error && /token|credential|revoked|expired/i.test(error.message)) {
        response.status(401).json({ error: { status: 'UNAUTHENTICATED', message: 'Sign-in expired. Sign in again.' } });
        return;
      }
      console.error(JSON.stringify({ level: 'error', module: 'driverGateway', functionName, message: error instanceof Error ? error.message : 'Unknown error' }));
      response.status(500).json({ error: { status: 'INTERNAL', message: 'The driver request could not be completed.' } });
    }
  },
);
