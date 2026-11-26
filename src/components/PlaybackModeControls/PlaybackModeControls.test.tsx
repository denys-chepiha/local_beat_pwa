// Core
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
// Components
import FullPlayer from '@/components/FullPlayer'
import MiniPlayer from '@/components/MiniPlayer'
// Services
import { usePlayerStore } from '@/store/usePlayerStore'

beforeEach(() => {
  usePlayerStore.setState({
    ...usePlayerStore.getInitialState(),
    currentTrackId: 'one', musicQueue: ['one', 'two', 'three'], musicQueueIndex: 0,
    nowPlaying: { title: 'Song', subtitle: 'Artist', label: 'Playlist', kind: 'music' },
  }, true)
})
afterEach(cleanup)

describe.each([['mini', MiniPlayer], ['full', FullPlayer]] as const)('%s player modes', (_, Player) => {
  it('has independent, single-tap toggles next to the song title', () => {
    render(<Player />)
    const title = screen.getByText('Song')
    const heading = within(title.closest(Player === MiniPlayer ? '.mini-main' : '.full-meta')!)
    const shuffle = heading.getByRole('button', { name: 'Shuffle', pressed: false })
    const repeat = heading.getByRole('button', { name: 'Repeat one track', pressed: false })
    expect(shuffle.querySelector('mask')).toBeInTheDocument()
    fireEvent.click(shuffle)
    expect(shuffle).toHaveAttribute('aria-pressed', 'true')
    expect(shuffle.querySelector('mask')).toBeNull()
    expect(repeat).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(repeat)
    expect(repeat).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(shuffle)
    expect(shuffle).toHaveAttribute('aria-pressed', 'false')
    expect(repeat).toHaveAttribute('aria-pressed', 'true')
    expect(usePlayerStore.getState().repeatMode).toBe('one')
    fireEvent.click(repeat)
    expect(usePlayerStore.getState().repeatMode).toBe('off')
  })

  it('keeps music controls out of audiobook transport', () => {
    usePlayerStore.setState({ source: 'audiobook' })
    render(<Player />)
    expect(screen.queryByRole('button', { name: 'Shuffle' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Repeat one track' })).toBeNull()
  })
})
