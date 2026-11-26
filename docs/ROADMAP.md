# Roadmap

## Music shuffle and repeat one

- [x] Start a fresh shuffle on playlist play and at the end of each pass. Preserve the active queue on resume.
- [x] Put Shuffle and Repeat one beside the track information in both music players.
- [x] Verify queue boundaries, native looping, system transport, persistence and touch layouts in browsers.
- [x] Merge the tested playback modes into `main` for version 1.1.0 (`b1f4b8b`).
- [ ] Verify the new modes on an installed iPhone PWA with a paired Apple Watch.

See plans/playback-modes.md for scope, risks and verification.

## Locked music playback

- [x] Deliver local music to the shared audio element during the initiating play or skip command.
- [x] Preserve a paused music session across lock and release it when video takes over.
- [x] Cover transport, local byte ranges, offline playback and the existing service worker update path.
- [x] Publish commit `391edb3` and verify the production assets and offline music controls on 2026-11-26.
- [ ] Verify pause, lock, resume, previous, next and card navigation on a paired iPhone and Apple Watch.

See plans/lock-screen-playback.md for scope and verification.

## Media and tablet reliability
Scope: playback correctness, security/performance review, reordering feedback, local video, tablet layouts. Non-scope: streaming, transcoding, cloud storage and framework replacement.
Dependencies: existing browser media/File APIs. Risks: Safari media permissions, codecs and external-drive availability.

- [x] Playback fixes with regression tests.
- [x] Animated and keyboard-accessible reordering.
- [x] Integrated local video with audio handoff and cleanup tests.
- [x] Tablet layout and PWA improvements.
- [x] Security/performance report and verification.

Definition of Done: `pnpm test` and `pnpm build` pass; browser checks recorded; physical-device limitations listed.

## Local reader
Scope: approved local document formats, persistent cover library, reading controls, responsive navigation and shared progress controls. Non-scope: editing, OCR, cloud sync, DRM, legacy office converters and visual identity replacement.
Dependencies: approved parsers and existing IndexedDB/PWA infrastructure. Risks: untrusted documents, storage eviction, PDF memory/assets, device-specific fullscreen and reflowed pagination.

- [x] Approve branch, formats, persistent storage and dependency licenses.
- [x] Implement bounded parsing and isolated rendering.
- [x] Add transactional library/cover storage and resume/bookmarks.
- [x] Implement paged/swipe/scroll, search, contents, presentation and fullscreen controls.
- [x] Integrate ordered tabs and common progress sliders.
- [x] Verify formats, persistence, offline behavior and responsive layouts; document device limitations.
- [x] Obtain commit approval and perform the configured release flow (main a071dec, Vercel production, 2026-10-23).
- [x] Verify live security headers and production Reader/video/offline behavior; verify previous-to-current service-worker activation and saved-video preservation in an isolated local browser.
- [ ] Verify installed PWA and real file persistence on physical iPad/Safari, including update completion on the device network.

Definition of Done for implementation: `pnpm test`, `pnpm build`, `pnpm audit`, `git diff --check`; browser evidence in docs/review-2026-10-23.md. Release requires the separate approval and device checks above.

## Performance and storage reliability
Scope: startup work, repeated storage writes, bulk queue changes and import lifecycle races. Non-scope: framework rewrites, server infrastructure and unmeasured caching layers.
Dependencies: existing stores and tests. Risks: independent media-session progress and failed/overlapping writes.

- [x] Establish build/test baseline at 85cecc2.
- [x] Defer secondary screens/parsers and video hydration.
- [x] Coalesce video progress writes and serialize queue/progress mutations.
- [x] Batch track removal and cancel abandoned import work.
- [x] Add race/recovery tests and record bundle measurements.

Definition of Done: regression tests and production build pass; measurements distinguish smaller initial bundles from increased offline assets. Commands: `pnpm test`, `pnpm build`.

## Reader touch experience
Scope: requested reader controls/fullscreen/gestures/motion, loading work and inline playlist naming. Non-scope: native iOS wrapper, new formats or storage migrations.
Dependencies: current renderers and browser APIs. Risks: iPhone fullscreen limits, pinch/scroll arbitration and canvas memory.

- [x] Remove reading progress slider; use accessible icon actions and immersive fullscreen exit.
- [x] Implement pinch, high-zoom panning and reduced-motion-aware page turns.
- [x] Add bounded PDF reuse, per-format loading and inline playlist name entry.
- [x] Verify tests/build, Chromium gestures and WebKit reading; record measured limits.
- [x] Obtain commit/release approval (2026-10-23).
- [x] Complete production deployment and live verification (code 2f3af23, 2026-10-23).
- [ ] Verify physical iPhone/iPad keyboard, gestures and installed fullscreen.

Definition of Done: pnpm test, pnpm build, git diff --check, browser evidence in docs/review-reader-experience-2026-10-23.md.

## Video playlist playback
Scope: auto-advance, repeat, unplayable-file handling and timeline keyboard seeking. Non-scope: transcoding, background playback and playlist reordering.
Dependencies: existing video session store and browser media APIs. Risks: Safari automatic starts without a tap and Web Audio resume after auto-advance.

- [x] Verify auto-advance, repeat and seeking in Chromium; record defects (2026-10-26).
- [x] Skip unplayable files during automatic runs, keep the playlist open, restart watched videos, persist repeat and use ten-second timeline keys, with regression tests (ADR-0008).
- [x] Release: commit, push, Vercel production deployment and live check (code a17a3d4, 2026-10-26).
- [ ] Verify auto-advance with sound on physical iPhone/iPad Safari, including after changing in-app volume.

Definition of Done: `pnpm test`, `pnpm build`, `git diff --check`; Chromium desktop and emulated-touch checks with real media.

## Video playlist order
Scope: animated drag and keyboard reordering, a compact one-time name sort (A–Z/Z–A) in the playlist heading and a persisted order (ADR-0009). Non-scope: persistent sort modes, sort undo, other sort keys and music playlist changes.
Dependencies: video session store and Web Animations API. Risks: touch-drag arbitration with scrolling on iPhone/iPad Safari and cleared preference storage.

- [x] Persist the playlist order and restore it on hydration, keeping files without a position last.
- [x] Add drag handles with shifting rows, edge auto-scroll, FLIP drop/sort animation, arrow keys and reduced motion.
- [x] Add the compact natural name sort to the playlist heading without interrupting playback.
- [x] Verify tests/build and Chromium mouse, emulated touch, keyboard, sort and reload checks.
- [x] Release: commit, push, Vercel production deployment and live check (code a0d137b, 2026-10-28).
- [ ] Verify touch dragging on physical iPhone/iPad Safari.

Definition of Done: `pnpm test`, `pnpm build`, `git diff --check`; Chromium desktop and emulated-touch checks with real media.
