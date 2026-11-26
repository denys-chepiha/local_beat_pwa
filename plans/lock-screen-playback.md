# Locked music playback

The reported sequence starts with music playing on an installed iPhone 15 Pro Max PWA. The listener pauses and locks the phone. The watch shows an empty Now Playing view and tapping the phone's card opens Box Timer.

- [x] Let the shared audio element request a track from the existing local database over a same-origin URL. Call play in the initiating command, support offline byte ranges and retain the blob path for older workers and first visits.
- [x] Keep the loaded music session available while paused. Explicitly release it when video takes control. Keep cancelled queue selections and rejected starts consistent.
- [x] Run player and worker regression tests, the complete test suite, the production build and an isolated offline browser check. Check first-install and worker capability fallback.
- [ ] On the reported iPhone 15 Pro Max, start a recognizable track from the updated Home Screen app. Pause in Local Beat, lock the phone and leave it paused for at least ten seconds. In Now Playing on the paired watch, select the iPhone and confirm the title, audible resume from the saved position, and both skip directions. Repeat Play and Pause on the iPhone Lock Screen. Tap the track title there and record which app opens. If Box Timer opens, record the title shown before the tap and whether a workout was running.

The manifest identity, storage schema, existing library and boxing timer stay in place. The operating system routes Now Playing commands and opens the card. Release rollback can restore the prior player and generated worker together. Neither version needs to migrate music files.
