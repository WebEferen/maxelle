# The phone build

Status on 1 January 2027. Version 0.2.0, app id `ai.maxelle.app`, Expo project `moxxylabs/maxelle`, app in `apps/mobile`.

- **iOS** is built and on TestFlight. Whether it was sent to App Store review is not recorded here.
- **Android** has never been built with EAS.

A ticked box is done. "Unverified" means nobody has confirmed it here: check it before you rely on it.

## iOS

Done:

- [x] Apple Developer membership and an app in App Store Connect (`ascAppId` in `eas.json`).
- [x] 20 EAS builds of 0.2.0: 13 preview and 7 production. 19 succeeded. Production build 3 failed because the provisioning profile lacked Sign in with Apple, which is fixed.
- [x] The latest is production build 8, from `main` at `c76158d`, on 1 January 2027.
- [x] 6 successful submissions to TestFlight. TestFlight reports no crashes.
- [x] Sign in with Apple, Google and GitHub are enabled in Supabase.
- [x] The encryption question is answered in `app.json` (see [Export compliance](#export-compliance)).

Remaining:

- [ ] Unverified: the test on a real iPhone, [listed below](#what-to-try-on-a-real-phone).
- [ ] Unverified: a push key (APNs) in `eas credentials`. Push from the server does not arrive without it.
- [ ] Unverified: France is left out of the countries of the app, or the French declaration is uploaded.
- [ ] Decide whether the first App Store version includes Always location and "Places I visit". Build 8 contains both: the feature is off by default, but there is no separate release switch that removes it.
- [ ] Unverified: the privacy answers in App Store Connect cover [location](#location), "Places I visit" included.
- [ ] Unverified: the age rating fits a feature that asks people to be 16 or older.
- [ ] Put the [note for Apple review](#note-for-apple-review) in App Store Connect. The earlier version in this file said the app needs only When In Use access and does not record visits. That is wrong for build 8.
- [ ] Unverified: a sign-in the reviewer can use, screenshots, description and the other store fields. Use a fresh email and password account with plan models, or give the sync code of an account that already syncs elsewhere. Without plan models, the reviewer cannot test the nearby search answered on the phone.
- [ ] Recommended before submitting, in the next build: make the Always text in `app.json` say that "Places I visit" is optional and shows a log, and that the AI model gets the position for nearby searches. Changing it needs a new build.
- [ ] Align the [privacy policy](https://maxelle.ai/privacy) and the consent screen with the code, or change the code. Decide this before submitting to App Store review. The exact point of a visit waits, encrypted, until the app next runs with the phone unlocked. Visits are deleted from the phone only when the app runs. The service keeps each copy for 56 days after it was sent, so a visit in that copy can be almost 112 days old. If the phone signs out while offline and cannot delete the copy at the service, that copy stays until it expires, while the policy says it is deleted at once.
- [ ] Unverified: paid plans sold through Stripe unlock answers in the app. The phone has no purchase link and no in-app purchase. Check this against App Review guidelines 3.1.1 and 3.1.3.
- [ ] Unverified: submission to App Store review, and its result.

## Android

Done:

- [x] The package name, icons, permissions and widgets are set in `app.json`.

Remaining:

- [ ] A Firebase project. Put its `google-services.json` in the app (`android.googleServicesFile`, not set yet) and its key in `eas credentials`, or push does not work. Reminders planned on the phone do not need it.
- [ ] A first build: `eas build --profile preview --platform android`, installed from the link.
- [ ] The test on a real phone, [listed below](#what-to-try-on-a-real-phone).
- [ ] Unverified: a Google Play developer account and an app in Play Console with the id `ai.maxelle.app`.
- [ ] A Google service account key for `eas submit`. `eas.json` has no Android entry under `submit` yet.
- [ ] The Data safety form, and the declaration for `USE_EXACT_ALARM`, which Google Play limits to alarm and calendar apps.
- [ ] A production build and its submission.

Android has no Sign in with Apple, no reminders at a place, no nearby search in the app, no Live Activities and no "Places I visit".

## Live before the build is used

- [x] All 11 migrations in `supabase/migrations` are applied to the project `bfmsnvgupfcwrlibhkre`.
- [x] Google, GitHub and Apple sign-in are enabled in Supabase.
- [ ] Unverified: `maxelle://sign-in` is among the redirect addresses of the live project, as it is in `supabase/config.jsonc`.
- [ ] Unverified: maxelle.ai runs the API of the commit the build was made from. The phone calls `/api/account`, `activities`, `alerts`, `computer`, `devices`, `documents`, `files`, `meeting`, `models`, `sync`, `visits` and `worker`.
- [ ] Unverified: `CRON_SECRET` is set there. Without it the scheduled job does not run: it sends scheduled reminders and deletes expired copies of visits at the service, so those copies stay longer than 56 days.
- [ ] Unverified: `EXPO_ACCESS_TOKEN` is set there. `/api/notify` needs it and `CRON_SECRET`. Scheduled reminders are sent without `EXPO_ACCESS_TOKEN`, unless enhanced push security is on in Expo.
- [ ] Unverified: `APNS_KEY`, `APNS_KEY_ID` and `APNS_TEAM_ID` are set there, or Live Activities are not updated while the app is closed.
- [ ] Unverified: the cloud computer image and service know phones, or watching it from the phone stays off.
- [ ] A new desktop release. The latest is 0.1.1 (28 December 2026), and `main` has commits after it. 0.1.1 has synced documents, but not the computer's side of "Places I visit": visits sent to it wait at the service and are not shown.

## Building

1. `npm i -g eas-cli` (28.5.0 or later), `eas login`, then work in `apps/mobile`.
2. `npx expo-doctor` (needs the network).
3. `eas credentials`: let EAS keep the signing certificate and the push key. After a new capability in `app.json`, let EAS renew the provisioning profile, or the build fails as production build 3 did.
4. For your own iPhone: `eas device:create`, then `eas build --profile preview --platform ios` and install from the link. `--profile simulator` makes a build for the iOS Simulator.
5. For TestFlight: `eas build --profile production --platform ios`, then `eas submit --profile production --platform ios`.

The build number is counted by EAS (`appVersionSource: remote`), so `app.json` has none. Raise `version` by hand for each release.

EAS Update is not used, so every change needs a new build, also one in JavaScript alone.

The pages with the document editors and the routine engine are built by `metro.config.cjs` before every bundle, so EAS needs no extra step.

### What to try on a real phone

- Sign in with each provider, and scan the sync code.
- Take and pick a photo, and dictate.
- Allow notifications and get one with the app closed.
- Open and share a document, and make, type in and reopen one document of each kind.
- Add an event to a calendar of the phone.
- Put the widgets on the home screen.
- Save a place, and open directions to it.
- On an iPhone: get a reminder on arriving, ask for places nearby, and see a Live Activity on the lock screen.
- On an iPhone: turn on "Places I visit", choose Always (or set Location to Always for Maxelle in the iOS settings), see a visit noted in Log of your visits after closing the app, then turn it off and see the log gone.

## Export compliance

EAS and App Store Connect ask whether the app uses encryption that is not exempt. `app.json` answers "no" for every build (`ITSAppUsesNonExemptEncryption: false`). The app does encrypt with its own code, not only Apple's: AES-GCM and hashes from `@noble` for sync, and SQLCipher for the databases on the phone. These are industry standard algorithms, for which Apple asks only for a French declaration, and only when the app is sold in France ([Apple's table](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)). So "no" holds only while **France is left out of the countries of the app**. To sell there, change the answer and upload the declaration. Whether a yearly US self-classification report is due is the owner's call, this is not legal advice.

## Permissions

The texts for the camera (scan the sync code, take a photo), the photo library, the microphone, speech recognition, calendars and location are in `app.json`. Notifications use the system's own question; the push entitlement comes from the `expo-notifications` plugin. No Face ID. Location is described next.

## Location

Location is optional. The app has two uses for it, with different access.

**While Using, on iPhone and Android.** Asked when the person saves the place where they are. On an iPhone also when they turn on a reminder at a place, ask for places nearby (the question can come while the agent answers) or set up Location in the list of permissions.

- To save a place where the person is now. An address can be typed instead, which needs no location permission. The address goes to Apple's map service on iPhone, or to the system's address search on Android. The point stays in an encrypted file on that phone until the place is deleted. Opening directions gives the point to the map app the person picks. With tasks and events, the app syncs only the name of the place, the task or event it belongs to, whether to remind the person there, and a mark that a phone knows the point.
- iPhone only: to remind at a place. iOS watches for it (`UNLocationNotificationTrigger`), at most 15 reminders at once. The app is not told at that moment when a reminder is delivered. When it next checks its reminders, it notes on the phone which ones iOS no longer has pending, without a time, so they do not repeat.
- iPhone only: to find places near the person when they ask. The position goes to Apple's map search. When an agent answers on the phone, the position, rounded to about 10 meters, and the places found also go to OpenAI or Anthropic through our server and the Vercel AI Gateway, after the person has allowed sending to them. Maxelle does not store the position. On Android the request opens the map app, without the position.

**Always, on iPhone only, for "Places I visit".** Off until the person turns it on in Settings, reads what is noted and confirms being 16 or older. Then iOS asks.

- iOS reports arrivals and departures (`CLVisit`), also while the app is closed, and may start the app for it. There is no continuous tracking and no `location` background mode.
- A new visit waits on the phone with its exact point, sealed, until the app next runs with the phone unlocked. The log then keeps either the place the person named or a point rounded to about 110 meters, never the exact one.
- Visits are deleted after 56 days, and those at a place without a name 28 days after the last visit there. This happens when the app runs, not on a timer.
- The log is shown to the person and used on the phone to suggest routines.
- Each paired computer has its own switch, off at first, for sending the log to that computer (at most 10 at the service). The phone sends it about once a day and sends a new copy after the person deletes visits or leaves a place out. What it sends: names the person gave and times rounded to 5 minutes, without coordinates, and nothing about places without a name. It is encrypted with a key our service does not have. The scheduled server job deletes each copy after 56 days from the time it was sent.
- A cloud model gets visits only on the computer, and only after the person agrees, each time. A summary made from visits stays in the conversation and syncs with it, and a model can read it later as part of the conversation.
- The person can delete one visit or all, or leave a place out. Turning the feature off deletes every visit on the phone and the copy at the service, and the computer deletes its own the next time it connects. Places the person named stay under "Your places", and summaries already written stay in their conversations.

Android asks for approximate and precise location only, with no background access.

For the App Store privacy answers: whether the position sent for a nearby search, and the sealed visits kept at the service, count as collected or linked data is the owner's decision. Keep the answers in line with the [privacy policy](https://maxelle.ai/privacy).

Android has neither the in-app nearby search nor the visit log, so neither applies to its Google Play Data safety form. On Android, a saved point leaves the phone only as the destination when the person opens a map app. A typed address still goes to the system's address search.

### Note for Apple review

> Location is optional, and the app works without it.
>
> While Using the App: to save a place the user names, to schedule a system notification for that place (UNLocationNotificationTrigger), and to find places nearby when the user asks. For a nearby search the position goes to Apple's map search. When an AI agent answers in the app, the position, rounded to about 10 meters, also goes to OpenAI or Anthropic through our server and the Vercel AI Gateway, after the user has allowed sending data to them. We do not store it. An address the user types to look up a place goes to Apple's map service.
>
> Always: used only by the optional feature "Places I visit", which is off by default. It uses the visit monitoring of iOS (CLVisit) to note arrivals and departures, also while the app is closed, to show the user a log and suggest routines. It does not track continuously, and the app declares no location background mode. Visits are encrypted on the phone and deleted after 56 days, when the app next runs. The user can delete one visit or all. Turning the feature off deletes them from the phone and our service. A computer that received them deletes its copy the next time it connects. Summaries the user added to conversations stay there.
>
> Each paired computer has a separate switch, also off by default, to send it the log, end-to-end encrypted: only names the user gave to places and times rounded to 5 minutes, never coordinates.
>
> The reminders and "Places I visit" need no account: tap Use only this phone at sign-in.
>
> To test While Using: at the end of the introduction tap Add something to the plan. Enter a title, tap Where, name the place, tap Use where I am now, then Continue, and allow location. Tap Done, turn on Remind me there, allow notifications, and tap Save.
>
> To test nearby search: sign in with the account provided, which has access to AI models, open a chat and ask the agent for cafes near me. Tap Allow to send data to the AI provider, and allow location if asked (tap Look around me if the app shows it).
>
> To test Always: on Home open Settings and turn on Places I visit. Check "I am 16 or older.", tap Turn on Places I visit, then Continue, and choose Change to Always Allow. If iOS does not offer it, set Location to Always for Maxelle in the iOS settings. The log is under Log of your visits in Settings. iOS decides when to report a visit, so the log can stay empty for a while.

## What Expo Go cannot show

- The database is not encrypted there: SQLCipher is only in a real build.
- No push from the server: Android does not allow it in Expo Go, and on iPhone it would not reach an app called Maxelle.
- No dictation: it is in our own native module.
- No reminders at a place, nearby search or "Places I visit": they are in our own native module.
- Do not judge sign-in there: the return to `maxelle://sign-in` belongs to our own app.
- Our icon, splash screen and permission texts are not used.
