/**
 * DrivX Cloud Functions.
 *
 * Everything a client is not allowed to decide — fares, roles, trip state,
 * payment results, driver eligibility — lives behind these endpoints. Phase 1
 * ships identity, roles and verification for real; later phases are declared
 * with their input contract and fail with `unimplemented` rather than pretending.
 */
export { bookingOptions, cancelBooking, createBooking, dispatchNewBooking, previewCoupon, quoteFare, registerDeviceToken, unregisterDeviceToken } from './functions/bookings';
export { notifyBookingCreated, notifyBookingStateChanged, notifyDriverDueCreated, notifyDriverDueSettled, notifyDriverVerification, retryWhatsAppTripUpdatesOnSchedule } from './functions/activityNotifications';
export { deliverNotificationPush } from './functions/pushNotifications';
export { getDriverEarningsSummary } from './functions/driverEarnings';
export { closeIdleWhatsAppSupportTickets, notifySupportTicketCreated, notifySupportTicketMessage, notifySupportTicketStatusChanged } from './functions/supportTickets';
export { adminAnnouncementCreated, generateAdminAnnouncement } from './functions/adminAnnouncements';
export { setDriverVerification } from './functions/driverVerification';
export { adminManageBooking, adminSetDriverAccountStatus, resetDriverOnboarding } from './functions/adminOperations';
export { manageAdminCustomers } from './functions/adminCustomers';
export {
  publishDriverCardOnAssignmentEvent,
  publishDriverCardOnImportedBookingEvent,
  syncDriverPhotoToAssignedTrips,
} from './functions/driverCard';
export { prepareDailyDriverSettlement, recordDriverDuePayment } from './functions/driverDues';
export { flagDriverOnFirstUpload, flagDriverOnResubmission } from './functions/driverReview';
export { manualAssign, publishDriverLocation, respondToAssignment, setAvailability, startTripApproach } from './functions/dispatch';
export { acceptDutyTerms } from './functions/duty';
export { driverGateway } from './functions/driverGateway';
export {
  trackBookingFunnel, getBookingConversion, getDemandMap, getPaymentRecovery,
  refreshPaymentRecovery, getEarningGoal, setEarningGoal,
} from './functions/insights';
export { requestAccountDeletion, finalizeAccountDeletion, retryAccountDeletionJobs, reconcileOrphanDriverProfiles } from './functions/accountDeletion';
export { beginDriverOnboarding, provisionNewAccount, provisionSelf, submitDriverApplication } from './functions/identity';
export { createPaymentOrder, paymentWebhook } from './functions/payments';
export { whatsappWebhook } from './functions/whatsappWebhook';
export { processWhatsAppMessage } from './functions/whatsappProcessor';
export {
  notifyWhatsAppBookingAssignmentCreated,
  notifyWhatsAppBookingAssignmentUpdated,
  retryWhatsAppBookingAssignments,
} from './functions/whatsappBookingAssignment';
export { resolvePlace, reverseGeocode, searchPlaces } from './functions/places';
export { rateTrip } from './functions/ratings';
export { finalizeDriverDailySettlements, remindDriverBeforePickup, sweepExpiredDriverOffers, sweepStaleDispatchPins, sweepStaleLocationData } from './functions/scheduled';
export { setRole } from './functions/roles';
export { chargeCommissionOnCompletion, chargeCommissionOnImportedTrip } from './functions/tripCommission';
export { approveSpeedSafetyPenalty, listSpeedSafetyIncidents } from './functions/speedSafety';
export { sendTripInvoicesOnCompletion, sendTripInvoicesOnImportedTrip, retryWhatsAppTripInvoiceDeliveriesOnSchedule } from './functions/tripInvoices';
export { claimDriverReferralCode, claimReferralCode, getRewards, manageRewardsAdmin, requestDriverRewardPayout, settleRewardsOnTripCompletion } from './functions/rewards';
export {
  confirmArrival,
  confirmCompletion,
  customerContactForAssignedDriver,
  recordOdometer,
  tripCodes,
  verifyTripOtp,
} from './functions/trip';

export { scheduledSystemHealth, getServiceQuality, getDemandForecast, inspectFare, listFareReviews, saveFareReview, getSystemHealth, runSystemHealth } from './functions/serviceInsights';

export { manageBusinessAccount, manageBusinessMember, listBusinessAccounts, getMyBusinessAccount, getBusinessStatement } from './functions/businessAccounts';

export { sweepBackupDispatch, releaseTripForBackup, adminReleaseTripForBackup, getBackupDispatch, saveBackupPolicy } from './functions/backupDispatch';

export { sweepTripConditions, submitTripCondition, getTripCondition, getTripConditionPhoto } from './functions/tripCondition';

export { markTripStopReached } from './functions/tripStops';

export { previewTripChange, respondTripChange, manageTripTemplate, getTripTemplates, getDriverDutyCalendar, suggestTripPickupTimes, scheduledTripChangeDispatchRetry } from './functions/tripChanges';

export { sweepPickupDelays, recordBookingReviewSignals, categorizeRatingFeedback, listOperationsSignals, reviewOperationsSignal, getSignalFeedback } from './functions/operationsSignals';
