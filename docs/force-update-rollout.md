# DrivX mobile force updates

Customer and Driver mobile builds watch the public Firestore document
`appConfig/requiredVersion`. The document is readable before sign-in and can be
written only by an administrator. It contains version numbers only.

After the new Customer or Driver build is approved and available in its store,
raise the matching platform minimum to that released version. Do not raise the
minimum before the store has the build, or users could be blocked from an update
they cannot install yet.

Example document:

```json
{
  "customer": {
    "ios": { "minimumVersion": "1.1.0", "minimumBuildVersion": "13" },
    "android": { "minimumVersion": "1.1.0", "minimumBuildVersion": "13" }
  },
  "driver": {
    "ios": { "minimumVersion": "1.1.0", "minimumBuildVersion": "13" },
    "android": { "minimumVersion": "1.1.0", "minimumBuildVersion": "13" }
  }
}
```

Use the exact version shown in the App Store or Google Play listing for that
surface and platform. The build number is optional and should match the store's
build/version code when it needs to be enforced separately. A missing platform
value leaves that platform available.
Once a device is below its minimum, the app shows a required update screen with
the platform's store link. The Driver iOS link currently opens the DrivX app
download page because a public Driver App Store listing is not configured here.

The app reads this one document live. If the policy cannot be read because of a
temporary Firebase or network failure, the app stays usable instead of locking
out customers or drivers.
