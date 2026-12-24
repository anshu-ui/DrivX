# DrivX iOS App Review

## Review status checked 22 December 2026

- DrivX Captain is **Waiting for Review** with build **1.0 (11)**. Apple’s December 15 feedback concerned build 7.
- App Privacy currently lists Precise Location and Photos or Videos for App Functionality, linked to the user. Neither is marked for tracking in the published label.
- Review notes describe an approved driver account, but the referenced Firebase test account is currently unverified, with driver status `not_started` and one document. The second account in the notes is a placeholder. The configured test OTP matches the first account’s note.
- The three production deletion functions (`requestAccountDeletion`, `finalizeAccountDeletion`, `retryAccountDeletionJobs`) reported ACTIVE. This checks deployment status, not completion of a real deletion.
- An MP4 is attached in App Store Connect. Its contents and physical-device capture were not verified.

## Source changes for the next build

- iOS build number is 12. Check App Store Connect for an unused number before archiving.
- Plist introspection passed for the separate customer, driver and admin variants. The combined variant could not be introspected because its Firebase iOS plist is absent. Use the driver-production profile for Captain.
- Driver camera and library prompts explain document uploads and optional trip condition photos. Customer builds do not declare camera or photo access.
- Background location is declared for driver-capable builds. Customer builds omit it and do not request always-on location. The driver app requests background access from the trip screen and stops its location task when the assignment ends.
- Firebase Analytics is configured without its advertising-ID support pod. Ad personalization and ad-network registration are disabled by default in the iOS plist. Check the production Google Analytics and third-party integrations before making tracking declarations.
- Account deletion is available from Account and from incomplete profile/access screens for eligible customer and driver accounts. It requires confirmation and starts the retryable backend cleanup.

## Before the next submission

1. Prepare a **dedicated review driver** with completed profile, genuine authorized documents, completed verification and any required onboarding payment. Verify sign-in and the approved state. Never use someone else’s private documents or approve an unverified production driver just for review. If genuine verification is impractical, implement an isolated demonstration environment that cannot receive real bookings or payments.
2. Prepare a separate test login for onboarding and permission prompts. Verify both Firebase test phone/OTP pairs on a physical device. Replace the placeholder in App Review Information with the working test login. Keep credentials in App Store Connect review fields.
3. On a physical device, record sign-in → Account → Delete account → confirmation. Use a disposable account without open bookings, and verify the backend cleanup completes. Record driver location sharing during an assigned trip while the app is backgrounded, then stopping when the trip ends.
4. Add the recordings and precise review instructions in App Review Information. Prepare an actual review trip or an isolated demo so the reviewer can exercise the background-location flow.
5. Verify App Privacy against actual app and SDK behavior, including analytics, payment and support integrations. If no cross-company advertising tracking or data-broker sharing occurs, keep location/photos disclosed for their real purposes without marking them as tracking. If tracking occurs, implement ATT before tracking and update the label accordingly.
6. Build the driver app with the `driver-production` EAS profile. Inspect the generated plist and test on a physical device. A new build is needed for native permission and background-mode changes. Select the new build in App Store Connect when ready to resubmit. The current waiting submission was left unchanged.

## Review reply draft

Use only after the corresponding build, accounts and recordings are ready.

> Hello App Review Team,
> Thank you for your feedback. We have updated the camera and photo-library purpose descriptions to explain driver verification uploads and trip condition photos. We have verified the App Privacy disclosures against the app’s actual data use.
>
> Account deletion is available under Account → Delete account. The user confirms by typing DELETE. The attached physical-device recording demonstrates the complete flow.
>
> Driver background location supports live location sharing during an assigned booking and stops when the booking ends. The attached physical-device recording demonstrates this behavior.
>
> The App Review Information fields contain working test sign-in details and instructions for accessing the completed driver and onboarding flows. Please let us know if you need any further information.
>
> Kind regards,
> DrivX Team
