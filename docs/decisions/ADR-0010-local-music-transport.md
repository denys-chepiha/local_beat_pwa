# ADR-0010 Local music delivery and system controls

## Status

Accepted. Paired-device verification is pending.

## Date

2026-11-26

## Context

Local Beat previously read each music file in page JavaScript before calling the audio element's play method. That read could outlive the user gesture that initiated playback. When the user paused before locking the iPhone, the player also skipped the visibility update that publishes the current track and controls. Earlier fixes had refreshed handlers, set the playback audio category and avoided pausing between tracks.

## Decision

When the controlling service worker confirms support, use a same-origin URL for the chosen track and call play during the initiating tap or system command. The worker reads the existing IndexedDB record and serves decoder byte ranges. It can also serve embedded artwork. The page uses blob URLs until a compatible worker takes control and can retry a failed media URL from the stored file. Audiobook delivery continues to use its existing loader.

The loaded audio element retains its metadata, position and transport actions after a user pause. Video explicitly releases the audio controls when its screen opens or its playback starts. An explicit pause cancels an outstanding track selection and preserves the position of the loaded track.

## Alternatives and consequences

Prefetching adjacent files would still leave the first tap, arbitrary playlist jumps and some rapid skip sequences waiting for a storage read. The worker approach adds range handling and a capability check during worker updates. Both paths use the existing library. Media bytes never enter the app shell cache. The operating system selects the active session and the application opened by a tap on the system card. [Media Session routing](https://www.w3.org/TR/mediasession/#routing)

## Validation and reconsideration

Run `pnpm test` and `pnpm build`. Verify offline playback from the existing library, including resume and next/previous. Check on the paired devices that the watch shows the title and can resume audible music while the phone is locked. Check the phone card's open destination separately. Revisit this decision if those controls still fail with an installed, updated player and the timer idle.
