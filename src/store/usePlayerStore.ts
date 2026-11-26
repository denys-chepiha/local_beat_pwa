// Core
import { create } from 'zustand'
// Services
import { db } from '@/services/db'
import { getLocalAudioUrl, initializeLocalAudioSource } from '@/services/localAudioSource/localAudioSource'
// Store
import { useLibraryStore } from '@/store/useLibraryStore'
import { useAudiobookStore } from '@/store/useAudiobookStore'
// Types
import type { Audiobook, AudiobookChapter, PlaybackSource, PlayerState, RepeatMode, Track } from '@/types'
// Utils
import { buildShuffledQueue } from '@/utils/shuffle/shuffle'

/** Single shared HTMLAudioElement — the most reliable option on iOS Safari.
 * Both music tracks and audiobook chapters play through this one element;
 * there is never a second, competing audio element. */
let audio: HTMLAudioElement | null = null
let initialization: Promise<void> | null = null
/** Object URL for whatever is currently loaded (track or chapter audio). */
let currentObjectUrl: string | null = null
/** Object URL for the current *music track's* embedded cover art. */
let currentCoverUrl: string | null = null
/** Cached object URL for the current *audiobook's* cover — kept across
 * chapter changes within the same book so we don't re-decode the cover image
 * on every chapter switch, only revoked when the active book changes. */
let currentBookCoverBookId: string | null = null
let currentBookCoverUrl: string | null = null

let musicSaveTimer: ReturnType<typeof setTimeout> | null = null
let audiobookSaveTimer: ReturnType<typeof setTimeout> | null = null
let listeningAccumSeconds = 0
let lastListeningTickAt = Date.now()

const CONTINUE_REWIND_SECONDS = 3
const CONTINUE_REWIND_MIN_POSITION = 8

/**
 * Whether the user wants audio to be playing, including a pending start.
 * Cleared on an explicit pause or a failed start. Used to tell an
 * iOS-initiated background suspension apart from a real user pause, and to
 * auto-resume when the app returns to the foreground.
 */
let intendedToPlay = false
let ownsMediaSession = false
let retryMusicWithBlob: ((autoplay: boolean) => Promise<void>) | null = null
let loadGeneration = 0
let cancelPendingSeek: (() => void) | null = null

function getAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio()
    // iOS background-audio hardening: a DOM-connected element with these
    // attributes survives lock-screen / app-switch far more reliably than a
    // detached `new Audio()`.
    audio.preload = 'auto'
    audio.setAttribute('playsinline', '')
    audio.setAttribute('webkit-playsinline', '')
    audio.setAttribute('x-webkit-airplay', 'allow')
    if (typeof document !== 'undefined' && document.body) {
      audio.style.display = 'none'
      document.body.appendChild(audio)
    }
  }
  return audio
}

/** Keep music in the playback category when WebKit suspends/reactivates output. */
function activatePlaybackSession() {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession
  if (!session) return
  try {
    session.type = 'playback'
  } catch {
    // Experimental API: ordinary media playback must still work without it.
  }
}

function resetBookCoverCache() {
  if (currentBookCoverUrl) URL.revokeObjectURL(currentBookCoverUrl)
  currentBookCoverUrl = null
  currentBookCoverBookId = null
}

interface NowPlayingMeta {
  title: string
  subtitle: string
  label: string
  kind: PlaybackSource
  chapterPosition?: { index: number; count: number }
}

interface PlayerStore {
  initialized: boolean
  source: PlaybackSource
  isPlaying: boolean
  isLoading: boolean
  playbackError: string | null
  currentTime: number
  duration: number
  volume: number
  coverUrl: string | null
  nowPlaying: NowPlayingMeta | null
  /** True when a prior session was restored but nothing has been played yet. */
  canResume: boolean

  // -- music session --
  currentTrackId: string | null
  currentPlaylistId: string | null
  musicQueue: string[]
  musicQueueIndex: number
  musicCurrentTime: number
  shuffleEnabled: boolean
  repeatMode: RepeatMode

  // -- audiobook session --
  currentBookId: string | null
  currentChapterId: string | null
  currentChapterIndex: number
  bookQueue: string[]
  bookQueueIndex: number

  restoreSource: (source: PlaybackSource) => Promise<void>
  init: () => Promise<void>
  playPlaylist: (playlistId: string, startTrackId?: string) => Promise<void>
  playRandom: (trackIds: string[], playlistId?: string | null) => Promise<void>
  playAudiobook: (bookId: string, opts?: { chapterId?: string; fromBeginning?: boolean }) => Promise<void>
  playChapter: (bookId: string, chapterId: string) => Promise<void>
  togglePlay: () => Promise<void>
  next: () => Promise<void>
  previous: () => Promise<void>
  previousTrack: () => Promise<void>
  seek: (time: number) => void
  setVolume: (volume: number) => void
  toggleShuffle: () => void
  toggleRepeatOne: () => void
  pause: () => void
  releaseMediaSession: () => void
  syncMusicQueue: () => void
  stop: () => void
  resume: () => Promise<void>
  handleTrackRemoved: (trackId: string) => void
  handleTracksRemoved: (trackIds: string[]) => void
  handleBookRemoved: (bookId: string) => void
}

export const usePlayerStore = create<PlayerStore>((set, get) => {
  // One adjacent pass in memory lets Previous/Next retrace a shuffle boundary.
  let adjacentPass: { current: string[]; previous?: string[]; next?: string[] } | undefined
  /** Persist the durable slice of player state to IndexedDB. Safe to call
   * regardless of which source is active — music and audiobook fields are
   * independent, so this never clobbers the "other" session's data. */
  const persistPlayerState = () => {
    const s = get()
    const state: PlayerState = {
      id: 'player',
      source: s.source,
      volume: s.volume,
      shuffleEnabled: s.shuffleEnabled,
      repeatMode: s.repeatMode,
      currentPlaylistId: s.currentPlaylistId,
      currentTrackId: s.currentTrackId,
      currentTime: s.source === 'music' ? s.currentTime : s.musicCurrentTime,
      queue: s.musicQueue,
      queueIndex: s.musicQueueIndex,
      currentBookId: s.currentBookId,
    }
    void db.playerState.put(state).catch(() => set({ playbackError: 'Could not save playback position. Check available storage.' }))
  }

  const persistThrottled = () => {
    if (musicSaveTimer) return
    musicSaveTimer = setTimeout(() => {
      musicSaveTimer = null
      persistPlayerState()
    }, 4000)
  }

  /** Save the current chapter's position (+ accumulated listening time) to
   * the Audiobook record — the single source of truth for resuming a book. */
  const flushAudiobookProgress = () => {
    const s = get()
    if (s.source !== 'audiobook' || !s.currentBookId || !s.currentChapterId) return
    void useAudiobookStore
      .getState()
      .saveChapterProgress(s.currentBookId, s.currentChapterId, { position: s.currentTime }).catch(() => set({ playbackError: 'Could not save audiobook progress. Check available storage.' }))
    if (listeningAccumSeconds > 0) {
      void useAudiobookStore.getState().addListeningTime(s.currentBookId, listeningAccumSeconds).catch(() => set({ playbackError: 'Could not save listening time.' }))
      listeningAccumSeconds = 0
    }
  }

  const flushAudiobookProgressNow = () => {
    if (audiobookSaveTimer) {
      clearTimeout(audiobookSaveTimer)
      audiobookSaveTimer = null
    }
    flushAudiobookProgress()
  }

  const tickAudiobookProgress = () => {
    const now = Date.now()
    const elapsed = (now - lastListeningTickAt) / 1000
    lastListeningTickAt = now
    if (get().isPlaying && elapsed > 0 && elapsed < 2) listeningAccumSeconds += elapsed
    if (audiobookSaveTimer) return
    audiobookSaveTimer = setTimeout(() => {
      audiobookSaveTimer = null
      flushAudiobookProgress()
    }, 5000)
  }

  /**
   * Register lock-screen / Now Playing transport handlers.
   *
   * iOS only shows three transport slots. For music we null the seek
   * handlers so previous/next track buttons take priority (the user can
   * still scrub via the timeline thanks to `seekto` + `setPositionState`).
   * For audiobooks, skipping ±30s within a chapter is far more valuable on
   * the lock screen than chapter skip, so we register seek handlers there
   * instead — iOS then shows skip buttons in place of prev/next, and chapter
   * navigation remains available inside the app.
   *
   * iOS recomputes the visible controls when metadata is published, and can
   * forget handlers registered only once at startup — so this is called both
   * on init and after every metadata update.
   */
  const registerMediaSessionHandlers = () => {
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    const setAction = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try { ms.setActionHandler(action, handler) } catch { /* Older Safari may not support every action. */ }
    }
    setAction('play', () => { void playAudio() })
    setAction('pause', () => get().pause())
    setAction('previoustrack', () => void get().previous())
    setAction('nexttrack', () => void get().next())
    setAction('seekto', (d) => {
      if (typeof d.seekTime === 'number') get().seek(d.seekTime)
    })
    if (get().source === 'audiobook') {
      setAction('seekforward', (d) => get().seek(get().currentTime + (d.seekOffset || 30)))
      setAction('seekbackward', (d) => get().seek(get().currentTime - (d.seekOffset || 30)))
    } else {
      setAction('seekforward', null)
      setAction('seekbackward', null)
    }
  }

  const clearAudioMediaSession = () => {
    ownsMediaSession = false
    if (!('mediaSession' in navigator)) return
    const ms = navigator.mediaSession
    ms.metadata = null
    ms.playbackState = 'none'
    try { ms.setPositionState?.() } catch { /* Older Safari may reject a position reset. */ }
    const actions: MediaSessionAction[] = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekforward', 'seekbackward']
    for (const action of actions) {
      try { ms.setActionHandler(action, null) } catch { /* Unsupported action. */ }
    }
  }

  const fallbackArtwork = [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
  ]

  const setMusicMediaSession = (track: Track | undefined) => {
    if (!('mediaSession' in navigator) || !track) return
    const coverUrl = get().coverUrl
    const artwork = coverUrl
      ? [{ src: coverUrl }]
      : fallbackArtwork
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album,
      artwork,
    })
    registerMediaSessionHandlers()
  }

  const setAudiobookMediaSession = (
    chapter: AudiobookChapter,
    book: Audiobook | undefined,
    coverUrl: string | null,
  ) => {
    if (!('mediaSession' in navigator)) return
    const artwork = coverUrl ? [{ src: coverUrl, sizes: '512x512', type: 'image/jpeg' }] : fallbackArtwork
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter.title,
      artist: book?.author || book?.title || 'Audiobook',
      album: book?.title || '',
      artwork,
    })
    registerMediaSessionHandlers()
  }

  const refreshAudioMediaSession = () => {
    const session = get()
    if (session.source === 'music' && session.currentTrackId) {
      setMusicMediaSession(useLibraryStore.getState().getTrack(session.currentTrackId))
    } else if (session.source === 'audiobook' && session.currentBookId && session.currentChapterId) {
      const books = useAudiobookStore.getState()
      const chapter = books.getChapters(session.currentBookId).find((item) => item.id === session.currentChapterId)
      if (chapter) setAudiobookMediaSession(chapter, books.getBook(session.currentBookId), session.coverUrl)
    }
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = getAudio().paused ? 'paused' : 'playing'
    updatePositionState()
  }

  // A remote Play is an idempotent command, not a UI toggle. Invoke play()
  // synchronously before changing Media Session state/handlers: the command's
  // playback authorization belongs to this callback, including after interruption.
  const playAudio = async () => {
    const a = getAudio()
    const session = get()
    if (session.isLoading) return
    if (session.source === 'music' ? !session.currentTrackId : !session.currentBookId) return
    if (!a.src) {
      await get().resume()
      return
    }
    if (a.error && retryMusicWithBlob) {
      await retryMusicWithBlob(true)
      return
    }
    const generation = loadGeneration
    set({ playbackError: null })
    try {
      intendedToPlay = true
      activatePlaybackSession()
      await a.play()
      if (generation !== loadGeneration) return
      refreshAudioMediaSession()
    } catch (error) {
      if (generation !== loadGeneration) return
      if (retryMusicWithBlob && (a.error || (error instanceof DOMException && error.name === 'NotSupportedError'))) {
        await retryMusicWithBlob(true)
        return
      }
      intendedToPlay = false
      set({ isPlaying: false, playbackError: 'Audio could not resume. Open Local Beat and press Play again.' })
      refreshAudioMediaSession()
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'
      console.warn('[player] audio resume rejected', error)
    }
  }

  const updatePositionState = () => {
    if (!ownsMediaSession || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return
    const a = getAudio()
    if (!Number.isFinite(a.duration) || a.duration <= 0) return
    try {
      navigator.mediaSession.setPositionState({
        duration: a.duration,
        position: Math.min(a.currentTime, a.duration),
        playbackRate: a.playbackRate || 1,
      })
    } catch {
      /* setPositionState can throw on some iOS versions — ignore. */
    }
  }

  const beginLoad = () => {
    const generation = ++loadGeneration
    cancelPendingSeek?.()
    cancelPendingSeek = null
    // Keep the current media session alive while IndexedDB reads the next file.
    // Replacing src/load below performs the actual transition synchronously.
    set({ isLoading: true, playbackError: null })
    return generation
  }

  const restorePosition = (position: number, generation: number) => {
    // A newly loaded source already starts at zero. Do not introduce a seek
    // during decoder startup unless there is a real saved position to restore.
    if (!Number.isFinite(position) || position <= 0) return
    const a = getAudio()
    const apply = () => {
      if (generation !== loadGeneration) return
      cancelPendingSeek = null
      const limit = Number.isFinite(a.duration) ? a.duration : position
      a.currentTime = Math.max(0, Math.min(position, limit))
      set({ currentTime: a.currentTime, ...(get().source === 'music' ? { musicCurrentTime: a.currentTime } : {}) })
      updatePositionState()
    }
    if (a.readyState >= 1) apply()
    else {
      set({ currentTime: position, ...(get().source === 'music' ? { musicCurrentTime: position } : {}) })
      a.addEventListener('loadedmetadata', apply, { once: true })
      cancelPendingSeek = () => a.removeEventListener('loadedmetadata', apply)
    }
  }

  const failLoad = (generation: number) => {
    if (generation !== loadGeneration) return
    intendedToPlay = false
    const s = get()
    set({ isLoading: false, isPlaying: false, playbackError: 'Could not open this audio file. Try selecting it again.',
      ...(s.source === 'music' ? { musicQueueIndex: s.currentTrackId ? s.musicQueue.indexOf(s.currentTrackId) : -1 } : {}),
    })
    getAudio().pause()
  }

  const loadMusicItem = async (trackId: string, autoplay: boolean, startAt = 0, useBlob = false): Promise<void> => {
    const generation = beginLoad()
    const lib = useLibraryStore.getState()
    const track = lib.getTrack(trackId)
    if (!track) { failLoad(generation); return }
    // On a controlled page the decoder can read IndexedDB through the worker.
    // Keep this path synchronous through play(), including the first user tap.
    const localUrl = useBlob ? null : getLocalAudioUrl(trackId)
    let src: string
    let coverUrl: string | null
    const oldAudioUrl = currentObjectUrl
    const oldCoverUrl = currentCoverUrl
    if (localUrl) {
      src = localUrl
      coverUrl = track.hasCover ? getLocalAudioUrl(trackId, 'artwork') : null
      currentObjectUrl = null
      currentCoverUrl = null
      retryMusicWithBlob = (shouldPlay) => {
        const a = getAudio()
        const position = a.readyState >= 1 ? a.currentTime : get().currentTime || startAt
        return loadMusicItem(trackId, shouldPlay, position, true)
      }
    } else {
      const record = await lib.getBlob(trackId).catch(() => undefined)
      if (generation !== loadGeneration) return
      if (!record) { failLoad(generation); return }
      src = URL.createObjectURL(record.blob)
      coverUrl = record.cover ? URL.createObjectURL(record.cover) : null
      retryMusicWithBlob = null
      currentObjectUrl = src
      currentCoverUrl = coverUrl
    }
    if (oldAudioUrl) URL.revokeObjectURL(oldAudioUrl)
    if (oldCoverUrl) URL.revokeObjectURL(oldCoverUrl)
    resetBookCoverCache()

    const a = getAudio()
    intendedToPlay = false
    a.loop = get().repeatMode === 'one'
    a.src = src
    a.load()

    const playlist = lib.getPlaylist(track.playlistId)
    set({
      source: 'music',
      currentTrackId: trackId,
      musicQueueIndex: get().musicQueue.indexOf(trackId),
      isLoading: false,
      isPlaying: false,
      duration: track.duration || 0,
      currentTime: 0,
      musicCurrentTime: 0,
      coverUrl,
      canResume: false,
      nowPlaying: {
        title: track.title,
        subtitle: track.artist,
        label: playlist?.name ?? 'Now Playing',
        kind: 'music',
      },
    })
    restorePosition(startAt, generation)
    if (autoplay) await playAudio()
    else setMusicMediaSession(track)
    if (generation === loadGeneration) persistPlayerState()
  }

  const playAtIndex = async (index: number, autoplay = true) => {
    const { musicQueue } = get()
    if (index < 0 || index >= musicQueue.length) return
    set({ musicQueueIndex: index })
    await loadMusicItem(musicQueue[index], autoplay)
  }

  const startMusicQueue = async (ids: readonly string[], playlistId: string | null, shuffle: boolean, startTrackId?: string) => {
    if (ids.length === 0) return
    flushAudiobookProgressNow()
    const state = get()
    const samePlaylist = state.currentPlaylistId === playlistId
    const queue = shuffle ? buildShuffledQueue(ids, {
      startWith: startTrackId,
      avoidFirst: samePlaylist ? state.currentTrackId ?? undefined : undefined,
      previous: samePlaylist ? state.musicQueue : undefined,
    }) : ids.slice()
    const index = !shuffle && startTrackId ? Math.max(0, queue.indexOf(startTrackId)) : 0
    adjacentPass = undefined
    set({ source: 'music', currentPlaylistId: playlistId, musicQueue: queue, shuffleEnabled: shuffle })
    await playAtIndex(index)
  }

  const crossShuffleBoundary = (queue: string[], direction: 'next' | 'previous') => {
    const neighbor = adjacentPass?.current === queue ? adjacentPass[direction] : undefined
    const forward = direction === 'next'
    const destination = neighbor ?? (forward
      ? buildShuffledQueue(queue, { avoidFirst: queue[queue.length - 1], previous: queue })
      : queue)
    adjacentPass = forward ? { current: destination, previous: queue } : { current: destination, next: queue }
    set({ musicQueue: destination })
    return playAtIndex(forward ? 0 : destination.length - 1)
  }

  /** Load a chapter's blob into the audio element. Plays when `autoplay`. */
  const loadChapterAtIndex = async (
    bookId: string,
    index: number,
    autoplay: boolean,
    startAtOverride?: number,
  ) => {
    const generation = beginLoad()
    const abStore = useAudiobookStore.getState()
    const chapters = abStore.getChapters(bookId)
    const chapter = chapters[index]
    if (!chapter) { failLoad(generation); return }
    const book = abStore.getBook(bookId)
    const [blobRecord, coverRecord] = await Promise.all([
      abStore.getBlob(chapter.audioBlobId),
      book?.coverBlobId && currentBookCoverBookId !== bookId ? abStore.getBlob(book.coverBlobId).catch(() => undefined) : undefined,
    ]).catch(() => [undefined, undefined])
    if (generation !== loadGeneration) return
    if (!blobRecord) { failLoad(generation); return }

    if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl)
    if (currentCoverUrl) {
      URL.revokeObjectURL(currentCoverUrl)
      currentCoverUrl = null
    }
    currentObjectUrl = URL.createObjectURL(blobRecord.blob)
    if (currentBookCoverBookId !== bookId) {
      resetBookCoverCache()
      currentBookCoverBookId = bookId
      currentBookCoverUrl = coverRecord ? URL.createObjectURL(coverRecord.blob) : null
    }
    const coverUrl = currentBookCoverUrl

    const a = getAudio()
    retryMusicWithBlob = null
    intendedToPlay = false
    a.loop = false
    a.src = currentObjectUrl
    a.load()

    const startAt = startAtOverride ?? chapter.lastPosition ?? 0

    set({
      source: 'audiobook',
      isLoading: false,
      isPlaying: false,
      currentBookId: bookId,
      currentChapterId: chapter.id,
      currentChapterIndex: index,
      bookQueue: chapters.map((c) => c.id),
      bookQueueIndex: index,
      duration: chapter.duration || 0,
      currentTime: 0,
      coverUrl,
      canResume: false,
      nowPlaying: {
        title: chapter.title,
        subtitle: book?.author || book?.title || 'Audiobook',
        label: book?.title ?? 'Audiobook',
        kind: 'audiobook',
        chapterPosition: { index, count: chapters.length },
      },
    })
    restorePosition(startAt, generation)
    setAudiobookMediaSession(chapter, book, coverUrl)

    if (autoplay) {
      try {
        activatePlaybackSession()
        await a.play()
      } catch {
        if (generation === loadGeneration) set({ isPlaying: false })
      }
    }


    if (generation !== loadGeneration) return
    void abStore.saveChapterProgress(bookId, chapter.id, { position: startAt }).catch(() => set({ playbackError: 'Could not save audiobook progress.' }))
    persistPlayerState()
  }

  const handleChapterEnded = async () => {
    const generation = loadGeneration
    const { currentBookId, currentChapterId, bookQueueIndex, bookQueue } = get()
    if (!currentBookId || !currentChapterId) return
    const abStore = useAudiobookStore.getState()
    const a = getAudio()
    const finalPosition = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : get().currentTime
    await abStore.saveChapterProgress(currentBookId, currentChapterId, {
      position: finalPosition,
      completed: true,
    })
    if (generation !== loadGeneration) return
    if (bookQueueIndex >= bookQueue.length - 1) {
      await abStore.markCompleted(currentBookId)
      if (generation !== loadGeneration) return
      intendedToPlay = false
      set({ isPlaying: false })
      return
    }
    await loadChapterAtIndex(currentBookId, bookQueueIndex + 1, true)
  }

  return {
    initialized: false,
    source: 'music',
    isPlaying: false,
    isLoading: false,
    playbackError: null,
    currentTime: 0,
    duration: 0,
    volume: 1,
    coverUrl: null,
    nowPlaying: null,
    canResume: false,

    currentTrackId: null,
    currentPlaylistId: null,
    musicQueue: [],
    musicQueueIndex: -1,
    musicCurrentTime: 0,
    shuffleEnabled: false,
    repeatMode: 'off',

    currentBookId: null,
    currentChapterId: null,
    currentChapterIndex: 0,
    bookQueue: [],
    bookQueueIndex: -1,

    init() {
      // Concurrent startup calls (including React StrictMode) must share one
      // restoration and one set of media listeners, or ended skips tracks.
      if (!initialization) {
        initialization = (async () => {
          if (get().initialized) return
          initializeLocalAudioSource()
          const a = getAudio()

          a.addEventListener('timeupdate', () => {
            if (get().isLoading || get().canResume || !a.src || a.readyState < 1) return
            const s = get()
            set({ currentTime: a.currentTime, ...(s.source === 'music' ? { musicCurrentTime: a.currentTime } : {}) })
            if (s.source === 'music') {
              persistThrottled()
            } else {
              tickAudiobookProgress()
            }
          })
          a.addEventListener('seeked', () => {
            if (a.loop) updatePositionState()
          })
          a.addEventListener('durationchange', () => {
            if (get().isLoading || get().canResume) return
            if (Number.isFinite(a.duration) && a.duration > 0) {
              set({ duration: a.duration })
              updatePositionState()
            }
          })
          a.addEventListener('play', () => {
            if (a.paused) return
            ownsMediaSession = true
            intendedToPlay = true
            lastListeningTickAt = Date.now()
            set({ isPlaying: true })
            refreshAudioMediaSession()
          })
          a.addEventListener('pause', () => {
            if (!a.paused) return
            // Distinguish an OS-initiated background suspension (iOS lock screen,
            // app switch) from a genuine user pause. We still keep playback intent
            // recorded so the app can auto-resume on return to the foreground.
            const systemSuspend = intendedToPlay && !a.ended && document.hidden
            if (systemSuspend) {
              console.warn(
                '[player] paused while hidden — iOS background suspension; will auto-resume on foreground',
                { currentTime: a.currentTime, readyState: a.readyState },
              )
            }
            set({ isPlaying: false })
            if (ownsMediaSession && 'mediaSession' in navigator) {
              navigator.mediaSession.playbackState = 'paused'
              updatePositionState()
            }
            if (a.src) persistPlayerState()
            if (get().source === 'audiobook') flushAudiobookProgressNow()
          })
          a.addEventListener('ended', () => {
            if (get().isLoading || !intendedToPlay || !ownsMediaSession) return
            if (get().source === 'audiobook') void handleChapterEnded().catch(() => set({ isPlaying: false, playbackError: 'Could not advance the audiobook. Try Next again.' }))
            else if (get().repeatMode === 'one') {
              a.currentTime = 0
              set({ currentTime: 0, musicCurrentTime: 0 })
              activatePlaybackSession()
              void a.play().catch(() => set({ isPlaying: false }))
            }
            else void get().next()
          })
          a.addEventListener('stalled', () =>
            console.warn('[player] stalled — network/decode stall while', document.hidden ? 'hidden' : 'visible'),
          )
          a.addEventListener('error', () => {
            if (!a.error || get().isLoading || (!ownsMediaSession && !intendedToPlay)) return
            if (retryMusicWithBlob) void retryMusicWithBlob(intendedToPlay)
            else failLoad(loadGeneration)
          })

          // Safety net: if iOS suspended playback while backgrounded, resume the
          // moment the app comes back to the foreground (intent is still "playing").
          // While hidden, flush whatever progress hasn't been persisted yet.
          document.addEventListener('visibilitychange', () => {
            // A listener can pause before locking. Video explicitly releases
            // the audio session on handoff, so a warm pause can retain controls.
            if (a.src && ownsMediaSession) refreshAudioMediaSession()
            if (document.hidden) {
              persistPlayerState()
              if (get().source === 'audiobook') flushAudiobookProgressNow()
              return
            }
            if (intendedToPlay && a.paused && a.src) {
              activatePlaybackSession()
              a.play().catch((err) =>
                console.warn('[player] foreground auto-resume rejected', err),
              )
            }
          })
          window.addEventListener('pagehide', () => {
            persistPlayerState()
            if (get().source === 'audiobook') flushAudiobookProgressNow()
          })

          // System / lock-screen / headphone controls.
          registerMediaSessionHandlers()

          // Restore prior session (without autoplay — iOS needs a user gesture).
          const saved = await db.playerState.get('player')
          if (!saved) {
            set({ initialized: true })
            return
          }

          const lib = useLibraryStore.getState()
          const lastTrack = saved.currentTrackId ? lib.getTrack(saved.currentTrackId) : undefined
          const playlist = saved.currentPlaylistId ? lib.getPlaylist(saved.currentPlaylistId) : undefined
          const musicQueue = (!saved.shuffleEnabled && playlist ? playlist.trackIds : saved.queue)
            .filter((id) => lib.getTrack(id))
          const abStore = useAudiobookStore.getState()
          const book = saved.currentBookId ? abStore.getBook(saved.currentBookId) : undefined
          const chapters = book ? abStore.getChapters(book.id) : []
          const chapterIndex = book && chapters[book.currentChapterIndex] ? book.currentChapterIndex : 0
          const chapter = chapters[chapterIndex]
          const source = saved.source ?? 'music'

          a.volume = saved.volume
          // Both remembered sessions survive reload; only the active source
          // determines the shared transport metadata and visible position.
          set({
            volume: saved.volume,
            shuffleEnabled: saved.shuffleEnabled,
            repeatMode: saved.repeatMode,
            source,
            currentPlaylistId: saved.currentPlaylistId,
            currentTrackId: lastTrack?.id ?? null,
            musicQueue,
            musicQueueIndex: lastTrack ? musicQueue.indexOf(lastTrack.id) : -1,
            musicCurrentTime: lastTrack ? saved.currentTime : 0,
            currentBookId: book?.id ?? null,
            currentChapterId: chapter?.id ?? null,
            currentChapterIndex: chapterIndex,
            bookQueue: chapters.map((item) => item.id),
            bookQueueIndex: chapter ? chapterIndex : -1,
            initialized: true,
          })

          if (source === 'music' && lastTrack) {
            set({
              currentTime: saved.currentTime,
              duration: lastTrack.duration || 0,
              canResume: true,
              nowPlaying: {
                title: lastTrack.title,
                subtitle: lastTrack.artist,
                label: lib.getPlaylist(lastTrack.playlistId)?.name ?? 'Now Playing',
                kind: 'music',
              },
            })
          } else if (source === 'audiobook' && book && chapter) {
            set({
              currentTime: book.currentTime,
              duration: chapter.duration || 0,
              canResume: true,
              nowPlaying: {
                title: chapter.title,
                subtitle: book.author || book.title,
                label: book.title,
                kind: 'audiobook',
                chapterPosition: { index: chapterIndex, count: chapters.length },
              },
            })
          }
        })()
      }
      return initialization
    },

    async restoreSource(source) {
      const s = get()
      if (s.source === source) return
      if (s.source === 'audiobook') flushAudiobookProgressNow()
      if (source === 'music' && s.currentTrackId && useLibraryStore.getState().getTrack(s.currentTrackId)) {
        await loadMusicItem(s.currentTrackId, false, s.musicCurrentTime)
        return
      }
      if (source === 'audiobook' && s.currentBookId) {
        const abStore = useAudiobookStore.getState()
        const book = abStore.getBook(s.currentBookId)
        if (book && abStore.getChapters(book.id).length) {
          await loadChapterAtIndex(book.id, book.currentChapterIndex, false, book.currentTime)
          return
        }
      }

      // Selecting an empty section still switches the transport source. Keep
      // the other section's remembered session available for a later return.
      get().releaseMediaSession()
      const a = getAudio()
      retryMusicWithBlob = null
      a.removeAttribute('src')
      a.load()
      if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl)
      if (currentCoverUrl) URL.revokeObjectURL(currentCoverUrl)
      currentObjectUrl = null
      currentCoverUrl = null
      resetBookCoverCache()
      set({ source, currentTime: 0, duration: 0, nowPlaying: null, coverUrl: null, canResume: false, playbackError: null,
        ...(source === 'music'
          ? { currentTrackId: null, musicCurrentTime: 0, musicQueueIndex: -1 }
          : { currentBookId: null, currentChapterId: null, currentChapterIndex: 0, bookQueue: [], bookQueueIndex: -1 }),
      })
      persistPlayerState()
    },

    playPlaylist(playlistId, startTrackId) {
      const playlist = useLibraryStore.getState().getPlaylist(playlistId)
      return startMusicQueue(playlist?.trackIds ?? [], playlistId, get().shuffleEnabled, startTrackId)
    },

    playRandom(trackIds, playlistId = null) {
      return startMusicQueue(trackIds, playlistId, true)
    },

    async playAudiobook(bookId, opts = {}) {
      const abStore = useAudiobookStore.getState()
      const book = abStore.getBook(bookId)
      const chapters = abStore.getChapters(bookId)
      if (!book || chapters.length === 0) return

      flushAudiobookProgressNow()
      if (get().source === 'music') persistPlayerState()

      let targetIndex: number
      let startAt: number
      if (opts.fromBeginning) {
        targetIndex = 0
        startAt = 0
      } else if (opts.chapterId) {
        const idx = chapters.findIndex((c) => c.id === opts.chapterId)
        targetIndex = idx >= 0 ? idx : 0
        const chapter = chapters[targetIndex]
        startAt = chapter.id === book.currentChapterId ? book.currentTime : chapter.lastPosition || 0
      } else {
        targetIndex = book.currentChapterId
          ? Math.max(0, chapters.findIndex((c) => c.id === book.currentChapterId))
          : 0
        const raw = book.currentTime || 0
        startAt = raw > CONTINUE_REWIND_MIN_POSITION ? raw - CONTINUE_REWIND_SECONDS : raw
      }

      const recording = abStore.recordPlayStart(bookId).catch(() => set({ playbackError: 'Could not save listening history.' }))
      await loadChapterAtIndex(bookId, targetIndex, true, startAt)
      await recording
    },

    async playChapter(bookId, chapterId) {
      await get().playAudiobook(bookId, { chapterId })
    },

    async togglePlay() {
      if (getAudio().paused) await playAudio()
      else get().pause()
    },

    async next() {
      const { source, musicQueueIndex, musicQueue, currentBookId, bookQueueIndex, bookQueue } = get()

      if (source === 'music') {
        if (musicQueue.length === 0) return
        if (musicQueueIndex < musicQueue.length - 1) {
          await playAtIndex(musicQueueIndex + 1)
        } else if (get().shuffleEnabled) {
          await crossShuffleBoundary(musicQueue, 'next')
        } else {
          // End of queue: loop back to the first track (cyclic playback).
          await playAtIndex(0)
        }
        return
      }

      // Audiobook: advance one chapter. No wraparound at the end — the
      // `ended` handler is what marks a book completed; a manual "next" press
      // on the last chapter is a no-op.
      if (!currentBookId || bookQueueIndex >= bookQueue.length - 1) return
      flushAudiobookProgressNow()
      await loadChapterAtIndex(currentBookId, bookQueueIndex + 1, true)
    },

    async previous() {
      if (get().source === 'music') {
        await get().previousTrack()
        return
      }
      const a = getAudio()
      // For audiobooks, restart the current chapter if we are more than 3s in.
      if (a.currentTime > 3) {
        a.currentTime = 0
        set({ currentTime: 0 })
        if (get().source === 'audiobook') flushAudiobookProgressNow()
        return
      }
      const { currentBookId, bookQueueIndex } = get()

      if (currentBookId && bookQueueIndex > 0) {
        flushAudiobookProgressNow()
        await loadChapterAtIndex(currentBookId, bookQueueIndex - 1, true)
      } else {
        a.currentTime = 0
        set({ currentTime: 0 })
      }
    },

    async previousTrack() {
      const { source, musicQueueIndex, musicQueue, currentBookId, bookQueueIndex } = get()
      if (source === 'music') {
        if (musicQueue.length === 0) return
        if (musicQueueIndex === 0 && get().shuffleEnabled) {
          await crossShuffleBoundary(musicQueue, 'previous')
          return
        }
        await playAtIndex(musicQueueIndex > 0 ? musicQueueIndex - 1 : musicQueue.length - 1)
        return
      }
      if (currentBookId && bookQueueIndex > 0) {
        flushAudiobookProgressNow()
        await loadChapterAtIndex(currentBookId, bookQueueIndex - 1, true)
      }
    },

    seek(time) {
      const a = getAudio()
      if (!Number.isFinite(time) || get().isLoading || get().canResume || !a.src) return
      const limit = Number.isFinite(a.duration) ? a.duration : get().duration
      const clamped = Math.max(0, Math.min(time, limit || time))
      a.currentTime = clamped
      const s = get()
      set({ currentTime: clamped, ...(s.source === 'music' ? { musicCurrentTime: clamped } : {}) })
      updatePositionState()
      if (s.source === 'audiobook') flushAudiobookProgressNow()
    },

    setVolume(volume) {
      if (!Number.isFinite(volume)) return
      const v = Math.max(0, Math.min(1, volume))
      getAudio().volume = v
      set({ volume: v })
      persistThrottled()
    },

    toggleShuffle() {
      const s = get()
      if (s.source !== 'music') return
      adjacentPass = undefined
      const target = s.isLoading ? s.musicQueue[s.musicQueueIndex] : s.currentTrackId
      let queue = s.musicQueue
      if (!s.shuffleEnabled) {
        queue = buildShuffledQueue(queue, { startWith: target ?? undefined, previous: queue })
      } else if (s.currentPlaylistId) {
        const playlist = useLibraryStore.getState().getPlaylist(s.currentPlaylistId)
        if (playlist) {
          // Reorder only the active queue. A pending library deletion can
          // still appear in the playlist until its transaction commits.
          const active = new Set(queue)
          queue = playlist.trackIds.filter((id) => active.has(id))
        }
      }
      set({ shuffleEnabled: !s.shuffleEnabled, musicQueue: queue, musicQueueIndex: target ? queue.indexOf(target) : -1 })
      persistPlayerState()
    },

    toggleRepeatOne() {
      if (get().source !== 'music') return
      const enabled = get().repeatMode !== 'one'
      getAudio().loop = enabled
      set({ repeatMode: enabled ? 'one' : 'off' })
      persistPlayerState()
    },

    pause() {
      const pendingPosition = cancelPendingSeek ? get().currentTime : 0
      ++loadGeneration
      cancelPendingSeek?.()
      cancelPendingSeek = null
      intendedToPlay = false
      const s = get()
      if (s.isLoading && s.source === 'music') {
        set({ musicQueueIndex: s.currentTrackId ? s.musicQueue.indexOf(s.currentTrackId) : -1 })
      }
      getAudio().pause()
      if (pendingPosition > 0) restorePosition(pendingPosition, loadGeneration)
      set({ isPlaying: false, isLoading: false })
      if (get().source === 'audiobook') flushAudiobookProgressNow()
      persistPlayerState()
    },

    releaseMediaSession() {
      clearAudioMediaSession()
      get().pause()
    },

    syncMusicQueue() {
      const s = get()
      const playlist = s.currentPlaylistId ? useLibraryStore.getState().getPlaylist(s.currentPlaylistId) : undefined
      if (!playlist || s.shuffleEnabled) return
      set({ musicQueue: playlist.trackIds.slice(), musicQueueIndex: s.currentTrackId ? playlist.trackIds.indexOf(s.currentTrackId) : -1 })
      persistPlayerState()
    },

    stop() {
      get().pause()
      const a = getAudio()
      intendedToPlay = false
      if (get().source === 'audiobook') flushAudiobookProgressNow()
      a.pause()
      a.currentTime = 0
      set({ isPlaying: false, currentTime: 0 })
      persistPlayerState()
    },

    async resume() {
      const s = get()
      if (s.source === 'music' && s.currentTrackId) {
        await loadMusicItem(s.currentTrackId, true, s.currentTime)
      } else if (s.currentBookId) {
        await loadChapterAtIndex(s.currentBookId, s.currentChapterIndex, true, s.currentTime)
      }
    },

    handleTrackRemoved(trackId) {
      get().handleTracksRemoved([trackId])
    },

    handleTracksRemoved(trackIds) {
      const removed = new Set(trackIds)
      const s = get()
      const newQueue = s.musicQueue.filter((id) => !removed.has(id))
      const currentRemoved = s.currentTrackId !== null && removed.has(s.currentTrackId)
      const pendingRemoved = s.isLoading && removed.has(s.musicQueue[s.musicQueueIndex])
      if (newQueue.length === s.musicQueue.length && !currentRemoved && !pendingRemoved) return
      const activeRemoved = s.source === 'music' && (currentRemoved || pendingRemoved)
      if (activeRemoved) {
        clearAudioMediaSession()
        retryMusicWithBlob = null
        ++loadGeneration
        cancelPendingSeek?.()
        cancelPendingSeek = null
        intendedToPlay = false
        if (musicSaveTimer) clearTimeout(musicSaveTimer)
        musicSaveTimer = null
        const a = getAudio()
        // Clear the source before pausing: its pause event must not persist
        // the removed track or produce a second write for this batch.
        a.removeAttribute('src')
        a.pause()
        a.load()
        if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl)
        if (currentCoverUrl) URL.revokeObjectURL(currentCoverUrl)
        currentObjectUrl = null
        currentCoverUrl = null
        set({
          musicQueue: newQueue, currentTrackId: null, musicQueueIndex: -1,
          musicCurrentTime: 0, isPlaying: false, isLoading: false,
          currentTime: 0, duration: 0, coverUrl: null, canResume: false, nowPlaying: null,
        })
      } else {
        const currentTrackId = currentRemoved ? null : s.currentTrackId
        const queueTarget = s.source === 'music' && s.isLoading
          ? s.musicQueue[s.musicQueueIndex]
          : currentTrackId
        set({ musicQueue: newQueue, currentTrackId,
          musicQueueIndex: queueTarget ? newQueue.indexOf(queueTarget) : -1,
          ...(currentRemoved ? { musicCurrentTime: 0 } : {}),
        })
      }
      persistPlayerState()
    },

    handleBookRemoved(bookId) {
      const { currentBookId } = get()
      if (currentBookId !== bookId) return
      if (get().source !== 'audiobook') { set({ currentBookId: null, currentChapterId: null, bookQueue: [], bookQueueIndex: -1 }); persistPlayerState(); return }
      get().releaseMediaSession()
      intendedToPlay = false
      getAudio().pause()
      if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl)
      currentObjectUrl = null
      resetBookCoverCache()
      getAudio().removeAttribute('src')
      set({
        currentBookId: null,
        currentChapterId: null,
        currentChapterIndex: 0,
        bookQueue: [],
        bookQueueIndex: -1,
        isPlaying: false,
        currentTime: 0,
        duration: 0,
        coverUrl: null,
        canResume: false,
        nowPlaying: null,
      })
      persistPlayerState()
    },
  }
})
