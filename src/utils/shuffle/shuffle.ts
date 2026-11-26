interface ShuffleOptions {
  startWith?: string
  avoidFirst?: string
  previous?: readonly string[]
}

const word = new Uint32Array(1)
const wordRange = 2 ** 32

function randomBelow(limit: number): number {
  // Discard the incomplete interval so every possible index is equally likely.
  const cutoff = wordRange - wordRange % limit
  do {
    crypto.getRandomValues(word)
  } while (word[0] >= cutoff)
  return word[0] % limit
}

export function buildShuffledQueue(trackIds: readonly string[], options: ShuffleOptions = {}): string[] {
  const ids = [...new Set(trackIds)]
  if (ids.length < 2) return ids
  const pinned = options.startWith === undefined ? -1 : ids.indexOf(options.startWith)
  const avoided = options.avoidFirst === undefined ? -1 : ids.indexOf(options.avoidFirst)
  // With two tracks, fixing or excluding the opener leaves just one order.
  const hasAlternative = ids.length > 2 || (pinned < 0 && avoided < 0)
  let queue: string[]
  do {
    queue = ids.slice()
    let first = pinned
    if (first < 0) {
      first = randomBelow(avoided < 0 ? ids.length : ids.length - 1)
      if (avoided >= 0 && first >= avoided) first++
    }
    ;[queue[0], queue[first]] = [queue[first], queue[0]]
    // The opening song is settled. Fisher–Yates shuffles the remaining slots.
    for (let end = queue.length - 1; end > 1; end--) {
      const index = 1 + randomBelow(end)
      ;[queue[index], queue[end]] = [queue[end], queue[index]]
    }
  } while (hasAlternative && options.previous?.length === queue.length &&
    options.previous.every((id, index) => id === queue[index]))
  return queue
}
