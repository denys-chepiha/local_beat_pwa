# ADR-0011 Music shuffle and repeat one

Accepted on 2026-11-26.

## Context

Starting a playlist and resuming a paused track serve different listening habits. Previously a shuffled playlist could start at the original first track's position in the shuffled queue, skip earlier entries and reuse the same permutation on every wrap. Repeat one took two taps in the full player.

## Decision

The play button on a playlist card starts a new pass. Selecting a song pins it to the opening slot. Enabling shuffle during playback keeps the current song and playhead. Resume uses the active queue, track and position already saved in IndexedDB.

Each pass draws its opening song from the eligible tracks and shuffles the remainder with Fisher–Yates. Web Crypto supplies random integers with rejection sampling. At a boundary, the last song is ineligible to open the next pass when another track exists. An exact repeat of the immediately preceding permutation is redrawn whenever another legal order exists. One adjacent pass in memory supports reversing a skip across the boundary. The saved record contains only the active queue. [Web Cryptography](https://www.w3.org/TR/webcrypto/#Crypto-method-getRandomValues)

Repeat one sets the shared music element's native loop flag. The browser seeks to the start at the end of the track. Manual skips still select a different queue entry. Loading an audiobook clears the loop flag, and loading music reapplies the saved preference. Existing records with repeat all retain ordinary cyclic playback. [HTML media playback](https://html.spec.whatwg.org/multipage/media.html#playing-the-media-resource)

## Alternatives and consequences

Choosing each next song independently allows duplicates before all songs have played. Keeping a permanent list of arrangements would add storage and eventually exhaust the possibilities. With two songs, preventing a repeat across the boundary requires alternating them. With one song, the next pass necessarily opens with that song.

## Validation and reconsideration

Run `pnpm test` and `pnpm build`. Verify a natural loop, a fresh pass, system Previous and Next across the boundary, and offline resume in a browser with real audio. Revisit the native loop integration if a paired device loses transport after repeating a song.
