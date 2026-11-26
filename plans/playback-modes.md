# Music shuffle and repeat one

The listener can start a playlist afresh or resume the active track. Both music players expose the same two playback preferences. Audiobook chapters retain their own transport behavior.

- [x] Generate a random permutation per pass. Honor an explicitly chosen song, avoid an immediate boundary repeat and retain only the current queue in storage.
- [x] Add one-tap controls beside track metadata and a whole-playlist start on the library card. Apply repeat one to the shared music element.
- [x] Exercise short queues, forward and backward skips, saved sessions and source changes. Run `pnpm test`, `pnpm build` and `git diff --check`. Check real media in WebKit and Chromium, including small touch layouts.

The implementation uses the existing player and IndexedDB record. The main risks are losing the active playhead while toggling modes and carrying music looping into an audiobook.
