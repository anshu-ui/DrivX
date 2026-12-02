# Apple App Review readiness

This checklist records what the repository now implements and what must still be completed in App Store Connect or on a physical review device. It cannot guarantee approval; the final binary, live backend, privacy answers and reviewer access must all agree.

## Implemented in the repository

- Customer and driver apps have separate, opaque launcher icons and app names.
- Both Account screens now put **Delete account** near the top, and open a confirmation screen requiring `DELETE`.
- The authenticated callable creates a deletion job, disables sign-in, and queues retryable server-side cleanup. It removes Firebase Auth, user/customer/driver profile data, nested document records, uploaded photos/documents, saved places, support chats, account-linked notifications, WhatsApp history, and user-linked booking details. A completion email is attempted only when Firebase Auth marks the account email as verified.
- Open bookings must be completed or cancelled before deletion. The server checks this again inside the deletion transaction and booking creation rechecks account status transactionally to close the creation/deletion race.
- Financial/trip totals that are needed for statutory or reconciliation purposes are de-identified; booking routes, tax details, driver/customer contact snapshots and uploaded invoice files are removed for the deleted person.
- Camera and photo-library purpose strings are added only to the driver build, where document/photo upload uses those features. The customer build does not request these permissions.
- Driver document upload opens the camera or an images-only photo picker; the app has no video picker flow.
- Native Firebase Analytics is configured without the advertising-ID support pod and with Google Ads on-device conversion event data disabled. The app currently sends fixed screen names to analytics, not route coordinates or document photos.
- The driver build enables background location because it streams the assigned driver position to a customer during an assigned booking. Going online by itself uses foreground location; the background task stops after booking completion/unassignment or sign-out. The customer build does not include the background-location plugin.
- Customer and driver privacy pages now describe in-app deletion, location behavior, analytics and any limited records that may be retained.

## App Store Connect: still an account-side task

App Privacy answers are not stored in this repository and were not changed. Apple requires disclosure of data collected by both the app and included third-party SDKs, even when used only for app functionality. Based on the source audit, review the applicable data types for:

- Contact details: name, phone number and email.
- Precise location during location-based booking/driver trip features.
- User content: profile/document photos, support conversations and entered trip/invoice details.
- Identifiers: account identifier and push/installation identifiers.
- Usage data: fixed screen-view analytics sent through Firebase Analytics in native apps and Google Analytics on web.
- Financial/tax data: driver payout information and any customer GST details entered for invoices.

Confirm each data type, purpose, retention and “linked to the user” answer against the production Firebase, Analytics, Cashfree and support configurations before saving. The iOS Analytics pod is now configured without its advertising-ID support pod; Google Ads on-device conversion data is also disabled. The rejection says Precise Location and Photos/Videos were marked as data used for tracking. If DrivX does not link these data types with third-party data for advertising or share them with a data broker, correct those App Store Connect answers: disclose collection for the actual app functionality, but do not mark it as tracking. Verify production Firebase Analytics/Google Analytics settings and any linked Google Ads or advertising products before saving; this repository cannot change App Store Connect or establish every project-level setting. Do not add an ATT prompt unless DrivX actually tracks users under Apple's definition.

The review covered build 7. The local iOS build number is now 8 so the next customer and driver binaries include these fixes. If App Store Connect already has a build 8 or later, increment beyond its latest build before archiving.

The account-deletion callable and its cleanup/retry handlers are present in the Functions source. The read-only live function listing could not complete because Firebase CLI could not access its local config store in this environment, so confirm these exports are deployed before asking a reviewer to exercise deletion. No Firebase deployment or App Store upload was run for this change.

## Before resubmitting

1. Create fully configured customer and driver review accounts and enter their credentials and any booking setup in App Store Connect review notes. Do not use a demo flow that bypasses real permissions or location behavior.
2. Use a physical iPhone with the production-like backend to demonstrate: sign-in; driver going online with foreground location; an assigned trip requesting background permission; customer-visible driver location while the app is backgrounded; and the background service stopping when that booking ends.
3. On a physical device, record sign-in, finding **Account → Delete account**, and the full confirmation flow in each app. Confirm sign-in is disabled, the server job completes, uploaded files are gone, and the verified-email receipt arrives where applicable. Start with no open bookings or cancel them in-app first.
4. Build fresh customer and driver iOS binaries from the updated config. Inspect the generated plists: the driver binary should contain the background `location` mode and the specific camera/photo purpose strings; the customer binary should not contain those permissions or the background location mode. Check the submitted icon for each app record is the corresponding unique customer/driver icon.
5. Save corrected App Privacy answers, demo credentials, location/deletion recordings and review notes in App Store Connect, then upload the new binaries. The demo-account provisioning, physical-device recordings, App Store Connect edits and upload cannot be completed from this repository.

## App Store Connect review note draft

> Account deletion is available in each app under Account → Delete account. The user confirms by typing DELETE. Open bookings must first be completed or cancelled. The account is disabled immediately and backend deletion usually completes within a few minutes; a confirmation email is sent for accounts with a verified email. To demonstrate driver background location, sign in to the driver demo account, accept the prepared review booking, allow background location, then background the app while the assigned trip is active. Location sharing stops when the booking ends. Customer and driver demo credentials and booking setup are provided in the App Review Information fields.

Replace this draft with actual demo credentials and a real test booking before submission. Add the physical-device recording showing assigned-trip location continuing while the driver app is backgrounded and stopping after trip completion, plus separate deletion-flow recordings for customer and driver accounts.
