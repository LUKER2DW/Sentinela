# ADR-0011: Mobile — PWA and Capacitor Android wrapper

Status: Accepted 2026-09-29; implemented, amended by ADR-0019 and ADR-0020.
Current APK: 1.12 (version code 13), 2026-09-30.

## Context and choice

The owner wants live view, playback, PTZ, talk, events and Cloud on the
phone. Reusing the React UI avoids a second product and auth scheme.

| Option | UI reuse | Decision |
|---|---|---|
| PWA | Entire SPA | Browser installation, Web Push |
| Capacitor | Same SPA in Android WebView | Native app lock, downloads, notifications and updates |
| TWA | Same SPA, restricted native integration | Not selected |
| Flutter | Separate UI/player implementation | Not selected |

H.265 playback depends on the device decoder. The app does not solve an
unsupported device by transcoding on the server.

## Current decision

- Capacitor 8 wraps the server origin. `Connection` selects `server.url`
  at launch from the bundled start screen; cookies/CSRF remain same-origin.
- ADR-0019 selected the public HTTPS path. Tailscale is optional private
  administration; embedded tailnet code is parked and Funnel is off.
- The bundled page supports retry/change address and explains offline/TLS
  failures. MainActivity preserves lock state across process death and
  handles renderer failures.
- Native code covers biometric/device-lock protection after five minutes
  away, downloads with authenticated pinned HTTPS, notifications (ADR-0020)
  and sideloaded updates.
- MainActivity is exported, so intents only open `/#/` pages: a path in
  an extra counts only with the token the app's own notifications carry
  (HMAC under a per-install key). `sentinela://open` opens invite pages and
  TV approval pages for the already paired address. A download is saved
  only after the person confirms it. The
  native session copy is bound to the server and pin it came from, and
  every native request carrying it stays on that origin and pin, without
  redirects. Pairing another house (not one of the current house's listed
  addresses) clears that copy, the push registration and, before the new
  page loads, the WebView's cookies: the app signs out and alerts are
  turned on again there.
- On Android, the download dialog shows elapsed time while the server
  prepares an export, then bytes received, speed, and an estimated time
  remaining when the file size is known. Exported clips are finalized MP4
  files with a duration and seek index. Downloads become available to
  other apps after the transfer finishes. On Android 10 and later they
  appear in `Downloads/Sentinela`. The completion dialog can open the
  file in a compatible external app.
- The SPA uses bottom tabs, a grouped More (*Mais*) menu, visible subpage/folder back
  buttons and safe-area spacing. Camera configuration, users and audit
  remain desktop tasks.
- The same APK opens a dedicated live viewer on Android TV. A browser can
  also open `/#/tv` through **Live → TV mode**. The viewer starts in the
  full-screen detailed view with one main stream. The grid opens up to
  four camera substreams per page. A tap or OK shows the view and mute
  controls until they have been idle for four seconds.
  It uses the regular sign-in and camera permissions. The remote's arrows
  move focus, OK selects, and Back returns from the detailed view to the
  grid. Pair a TV by typing the address or pasting the pairing code. The
  loading and TV sign-in screens share the Sentinela login artwork.
- The TV sign-in screen generates a five-minute QR request on HTTPS. Scan it with the
  phone's camera or the Sentinela scanner on Live, using the same paired
  server address. Verify the code on both screens and approve with the
  signed-in account. Only the TV can redeem the approval, once, into its own
  session. The server rechecks the approving session and its two-step login
  state at redemption. A household APK with a configured address and pin
  uses that pair on first launch on TV. The generic APK learns its house
  through pairing before it can generate a sign-in code.
- The APK is built locally and signed with the persistent household key.
  It is not distributed through the Play Store; iOS remains a PWA.

## Release configuration

Keep these outside Git under `~/.sentinela-android/`:

- `release.jks` and `keystore.pass`: Android signing identity.
- `connection.json`: `domain_url` (HTTPS origin) and
  `public_cert_sha256` (64 hex characters, exact server certificate).

Explicit environment variables can override the connection values.
Gradle validates every release; `build-apk.sh` checks the generated pin
before copying the signed APK. Obtain the fingerprint through trusted SSH
and compare it to the served certificate. Normal system trust or the exact
pin is required; do not accept all TLS certificates.

The separate `.dev` app uses direct notifications and locally generated
debug Firebase configuration. It does not register in the release Firebase
application.

## Updates and recovery

`build-apk.sh` generates `mobile/build/sentinela.apk`.
`publish-apk.sh` publishes its version/size/hash through authenticated
`/api/app/latest` and `/api/app/sentinela.apk`. App 1.9+ downloads the APK,
checks its SHA-256 and opens Android's installer; Android enforces the same
signing key and installation-source permission.

APK 1.11 was published without its certificate fingerprint because a
temporary environment importer missed digits in the variable name. It
cannot connect to the household self-signed server, including its updater.
A manual same-key 1.12 install recovers it without uninstalling.
Permanent connection configuration and release rejection prevent recurrence.

## Historical changes

The first implementation used a fixed tailnet URL and ntfy/UnifiedPush.
ADR-0019 then tested public TLS, embedded tailnet and Funnel, selecting
public TLS. Round 4 replaced UnifiedPush with a direct foreground stream.
ADR-0020 makes Firebase the Android wake-up transport, with that direct
stream retained as a fallback.

## Consequences

+ Desktop, PWA and Android share the UI and session model.
+ Native notifications need no fixed foreground notice while FCM works.
- Remote operation needs the chosen server origin to be reachable.
- Toolchain, signing key and trusted TLS configuration belong to the owner.
- Real-device acceptance is tracked separately; a successful build is not an
  end-to-end delivery test.
