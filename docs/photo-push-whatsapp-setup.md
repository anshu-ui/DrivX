# DrivX upload and delivery setup

## Photo uploads

The driver app converts selected photos to JPEG before uploading. The same flow is used for camera, gallery and screenshots. It keeps document uploads below 8 MiB and trip condition photos below 2 MB. A device must be able to decode the selected format. If it cannot, the app asks the driver to export a JPEG or PNG or take another photo.

The PAN, Aadhaar and licence checklist currently requires front and back images. Use clear, readable images. Build new Android and iOS binaries for both apps because the shared trip-condition screen imports the native conversion module. Rebuild the web apps as well.

## Push notifications

1. Open Firebase project `drivx-116de`, then Project settings → Cloud Messaging.
2. Under Apple app configuration, verify the APNs authentication key for `in.drivx.driver` and `in.drivx.customer`. Upload the correct Apple `.p8` key with its Key ID and Team ID if missing or invalid. Keep the key private.
3. In the signed app, open Account → Enable push alerts and allow the operating-system prompt. The app registers the token for that app surface.
4. Test a new booking on a test iPhone and Android device with the app open, in the background and closed. Check the in-app inbox and the push delivery record separately.

For browser push, verify the Firebase Web Push VAPID public key, HTTPS and the correct service worker. Browser permissions must be granted per browser. On supported iPhones, install the web app to the Home Screen before enabling browser push.

## WhatsApp templates

In WhatsApp Manager, select the same business account and sending number used by DrivX. Create the following English (`en`) Utility templates. Use a generic sample PDF for each Document header and provide sample values for every body variable. Submit for Meta approval.

| Template | Header | Suggested body |
| --- | --- | --- |
| `drivx_booking_assigned` | Document | Hello {{1}}, driver {{2}} has been assigned to booking {{3}}. Your booking confirmation is attached. |
| `drivx_driver_assignment` | Document | Hello {{1}}, booking {{2}} for customer {{3}} has been assigned to you. Your trip sheet is attached. |
| `drivx_trip_update` | None | DrivX update for booking {{1}}. {{2}} Please check the app for details. |
| `drivx_customer_trip_invoice` | Document | Hello {{1}}, your DrivX trip {{2}} is complete. Invoice {{3}} is attached. |
| `drivx_driver_trip_statement` | Document | Hello {{1}}, your DrivX trip {{2}} statement is attached. Use reference {{3}} when contacting support. |

The variables are positional. Example values can be Alex, Sam, DRX-123456 or INV-123456 as appropriate. Check the approved name, locale, category and header against `functions/.env.drivx-116de`. If Meta assigns a different name or locale, update the corresponding `WHATSAPP_*_TEMPLATE_NAME` and language settings and redeploy the affected Functions. Never put a real customer's identity documents in a template sample.

Test with opted-in customer and driver test accounts. Outside the 24-hour customer service window, the approved template must match the configured language and parameters. Review failed delivery records before retrying, and avoid sending duplicate or obsolete trip updates.
