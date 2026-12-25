# The next phone build

Nothing here has been run. Version 0.2.0, app id `ai.maxelle.app`, Expo project of `moxxylabs`.

## Live before the build is used

1. maxelle.ai with the API of this branch or later (`/api/account`, `sync`, `documents`, `devices`, `computer`, `files`, `alerts`) and all four migrations in `supabase/migrations`.
2. Supabase auth with `maxelle://sign-in` among the redirect addresses, and Google and GitHub sign-in on (`supabase/config.jsonc`).
3. A cloud computer image and service that know phones, or watching it from the phone stays off.
4. A desktop release with the same code. Without it the phone cannot ask for a change to a document, and older documents show no date or author.

## Steps for the owner, in order

1. Check the export answer below.
2. Apple Developer membership, and an app in App Store Connect with the id `ai.maxelle.app`.
3. `npm i -g eas-cli`, `eas login`, then work in `apps/mobile`.
4. `npx expo-doctor` (needs the network).
5. `eas credentials`: let EAS keep the signing certificate and create a push key (APNs). Push from the server does not arrive without it.
6. On your own iPhone first: `eas device:create`, then `eas build --profile preview --platform ios` and install from the link.
7. On it, try: sign in, scan the sync code, take and pick a photo, allow notifications and get one with the app closed, open and share a document, and make, type in and reopen one document of each kind.
8. `eas build --profile production --platform ios`, then `eas submit --profile production --platform ios` for TestFlight.

Android also needs a Firebase project: put its `google-services.json` in the app (`android.googleServicesFile`) and its key in `eas credentials`, or push does not work.

The build number is counted by EAS (`appVersionSource: remote`), so `app.json` has none. Raise `version` by hand for each release.

The page with the document editors is built by `metro.config.cjs` before every bundle, so EAS needs no extra step.

## Export compliance

EAS and App Store Connect ask whether the app uses encryption that is not exempt. The owner of the account answers, so `app.json` says nothing. The app does encrypt with its own code, not only Apple's: AES-GCM and hashes from `@noble` for sync, and SQLCipher for the database on the phone. These are industry standard algorithms, for which Apple asks only for a French declaration, and only when the app is sold in France ([Apple's table](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)). So "no" holds only while **France is left out of the countries of the app**. To sell there, answer "yes" and upload the declaration. Whether a yearly US self-classification report is due is your call, this is not legal advice.

## Permissions

The camera (scan the sync code, take a photo) and the photo library texts are in `app.json`. Notifications use the system's own question; the push entitlement comes from the `expo-notifications` plugin. Dictation asks for the microphone and speech recognition. Location is While Using only, asked when the person saves a place or turns on a reminder there (the text is in the `expo-location` entry of `app.json`): no Always, no background mode, no record of visits. Android has places and directions, not reminders on arrival. No Face ID.

For the store forms: location is not collected. A note for Apple review: "Location is optional. It is used to save a place the user names and to schedule a system notification for that place (UNLocationNotificationTrigger). The app needs only When In Use access, does not record visits and does not send coordinates to our servers. To test: add a task, choose Where, save a place, turn on Remind me there."

## What Expo Go cannot show

- The database is not encrypted there: SQLCipher is only in a real build.
- No push from the server: Android does not allow it in Expo Go, and on iPhone it would not reach an app called Maxelle.
- Do not judge sign-in there: the return to `maxelle://sign-in` belongs to our own app.
- Our icon, splash screen and permission texts are not used.
