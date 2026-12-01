# Gym

One button that checks you in to the gym at Glasgow Club Gorbals. Tap **Check in** and the
Android app books the next free 15-minute slot at £0, without opening Glasgow Club's site.

The earlier version (ALT Fitness and Glasgow Club classes, bookings, calendar) is in git history
before the "One button" commit.

## Get the app

Download **https://raw.githubusercontent.com/alicelariviere/gym-classes/gh-pages/app/gym.apk**
on the Pixel and install it. The web version at https://alicelariviere.github.io/gym-classes/
can only link to Glasgow Club's page.

## Run the web part locally

```bash
npm install
npm run dev
```

## Feedback from your phone

The feedback pencil is off. Add `?feedback=on` to the link to turn it on, `?feedback=off` to hide it.

## Android app (one-tap Glasgow Club check-in)

The Android app wraps the live site (it loads https://alicelariviere.github.io/gym-classes/),
so most changes only need a web publish. Its one native addition is a Glasgow Club bridge:

- `android/app/src/main/java/.../GlasgowClubPlugin.java` keeps Glasgow Club's own website in a
  second web view, signed in as you. You sign in there once; the app never sees the password.
- `public/gc-book.js` runs on Glasgow Club's gym page and taps through a booking: next free slot,
  check the price is £0, book, confirm. It stops instead of paying anything. It's fetched fresh
  each time, so fixes don't need a reinstall.
- When Glasgow Club has signed the app out, it signs back in with the login saved on the phone
  (encrypted with an Android Keystore key, never backed up, only typed into Glasgow Club's own
  login page). It asks for the login the first time, or if Glasgow Club rejects it.

Build the APK (needs the Android SDK, and the signing key that lives only on your Mac):

```bash
npm run build && npx cap sync android
cd android && ./gradlew assembleRelease
# app/build/outputs/apk/release/app-release.apk
```

`android/gym-release.keystore` and `android/keystore.properties` are the signing key and its
passwords. They're not in git. Keep them: updates only install over the top if they're signed
with the same key.
