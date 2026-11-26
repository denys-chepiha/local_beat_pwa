// Core
import { afterEach, describe, expect, it, vi } from 'vitest'
// Utils
import { buildShuffledQueue } from './shuffle'

function draw(...numbers: number[]) {
  return vi.spyOn(crypto, 'getRandomValues').mockImplementation((buffer) => {
    const value = numbers.shift()
    if (!(buffer instanceof Uint32Array) || value === undefined) throw new Error('Unexpected random draw')
    buffer[0] = value
    return buffer
  })
}

afterEach(() => vi.restoreAllMocks())

describe('shuffle passes', () => {
  it('can produce all 24 orders of four songs equally often without changing the playlist', () => {
    const orders = new Set<string>()
    const songs = Object.freeze(['a', 'b', 'c', 'd'])
    for (let first = 0; first < 4; first++) {
      for (let next = 0; next < 3; next++) {
        for (let last = 0; last < 2; last++) {
          const rng = draw(first, next, last)
          orders.add(buildShuffledQueue(songs).join(''))
          rng.mockRestore()
        }
      }
    }
    expect(orders.size).toBe(24)
  })

  it('redraws an identical pass even when the opening song was explicitly selected', () => {
    const songs = ['a', 'b', 'c']
    const rng = draw(1, 0)
    expect(buildShuffledQueue(songs, { startWith: 'a', avoidFirst: 'a', previous: songs })).toEqual(['a', 'c', 'b'])
    expect(rng).toHaveBeenCalledTimes(2)
  })

  it('rejects an out-of-range random word before selecting the opening track', () => {
    draw(0xffffffff, 2, 1)
    expect(buildShuffledQueue(['a', 'b', 'c'])).toEqual(['c', 'b', 'a'])
  })

  it('draws from every eligible opening slot when the last song must be excluded', () => {
    const orders = new Set<string>()
    for (let first = 0; first < 2; first++) {
      for (let last = 0; last < 2; last++) {
        const rng = draw(first, last)
        orders.add(buildShuffledQueue(['a', 'b', 'c'], { avoidFirst: 'b' }).join(''))
        rng.mockRestore()
      }
    }
    expect(orders).toEqual(new Set(['abc', 'acb', 'cab', 'cba']))
  })

  it('handles empty, single and two-song queues, including a repeated track ID', () => {
    expect(buildShuffledQueue([])).toEqual([])
    expect(buildShuffledQueue(['a', 'a'], { previous: ['a'] })).toEqual(['a'])
    const songs = ['a', 'b']
    expect(buildShuffledQueue(songs, { avoidFirst: 'b', previous: songs })).toEqual(songs)
    expect(buildShuffledQueue(songs, { startWith: 'b', previous: ['b', 'a'] })).toEqual(['b', 'a'])
    draw(0, 1)
    expect(buildShuffledQueue(songs, { previous: songs })).toEqual(['b', 'a'])
  })
})
