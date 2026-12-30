# Submit SottoFM for App Review

Run **iOS App Store build** from the owner account on `main`. Use the full
commit SHA, marketing version and build number from the reviewed change.
Confirm the build number is still unused in App Store Connect. The source
checks and both iPhone and iPad tests must pass at that SHA. If a workflow
skipped its tests, dispatch **CI** or **Release surfaces** on the same commit.

Both workflows for iOS use GitHub's `xcode-27` runner. **Release surfaces**
builds an unsigned Release archive and runs the iPhone and iPad tests without
signing credentials. Check the archive log for the device SDK and minimum
iOS version. The app supports iOS 18 and later. **iOS App Store build** checks
that the archive and exported IPA use the iOS 27 device SDK or later before
sending the build to Apple.

## Choose a signing method

Restrict the `ios-app-store` GitHub environment to the `main` branch. Both
methods use `ASC_API_KEY_ID`, `ASC_ISSUER_ID` and `ASC_API_KEY_P8` for Apple
validation and upload.

- **automatic** uses Xcode cloud signing. The team must allow the App Store
  Connect key to sign builds.
- **manual** uses an existing Apple Distribution identity and its iOS App Store
  profile for `fm.sotto.app`. Check that the profile grants Associated Domains
  and names only that certificate. The job signs locally on the hosted runner
  and leaves the team's signing records alone.

For manual signing, load these temporary environment secrets from the signing
vault. Use single-line base64 for each binary file. Keep the files out of the
checkout and pass secret values through standard input.

| Secret                     | Value                                                        |
| -------------------------- | ------------------------------------------------------------ |
| `SOTTO_IOS_P12_BASE64`     | Encrypted PKCS#12 containing the certificate and private key |
| `SOTTO_IOS_P12_PASSWORD`   | Password for the PKCS#12 file                                |
| `SOTTO_IOS_PROFILE_BASE64` | Matching App Store provisioning profile                      |

## Validate and submit

![Three simulated runs showing a mismatched identity, validation and upload](../../.github/assets/ios-manual/signing.gif)

1. Leave **Upload** off. Check the signed app identifier, version and build
   in the run log. Wait for Apple validation to pass.
2. Check the commit and build number again. Run the same inputs with **Upload**
   on. The job validates the newly signed IPA before sending it to Apple.
3. Remove the three temporary environment secrets after the upload or if the
   release stops. If the connection broke during upload, check App Store
   Connect for the build before retrying.
4. Wait for the build to finish processing. Attach it to the intended iOS
   version. Verify release notes, reviewer access, screenshots and release
   timing before submitting for review. Upload and review are separate steps.
