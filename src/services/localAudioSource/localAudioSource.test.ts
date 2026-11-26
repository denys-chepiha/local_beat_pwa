// Core
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const capability = 'local-beat/audio-v1'
class TestPort {
  onmessage: ((event: MessageEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  close = vi.fn()
}
class TestChannel {
  port1 = new TestPort()
  port2 = new TestPort()

  constructor() {
    channels.push(this)
  }
}
class TestWorkerContainer extends EventTarget {
  controller: { postMessage: ReturnType<typeof vi.fn> } | null = { postMessage: vi.fn() }
}

let channels: TestChannel[]
let workers: TestWorkerContainer
let client: typeof import('./localAudioSource')
const reply = (data: unknown) => new MessageEvent('message', { data })

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  channels = []
  workers = new TestWorkerContainer()
  vi.stubGlobal('navigator', { serviceWorker: workers })
  vi.stubGlobal('MessageChannel', TestChannel)
  client = await import('./localAudioSource')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('service worker local media URLs', () => {
  it('publishes synchronous, encoded URLs only after the active controller confirms support', () => {
    const listen = vi.spyOn(workers, 'addEventListener')
    expect(client.getLocalAudioUrl('song')).toBeNull()
    client.initializeLocalAudioSource()
    client.initializeLocalAudioSource()
    const channel = channels[0]
    expect(listen).toHaveBeenCalledTimes(1)
    expect(workers.controller?.postMessage).toHaveBeenCalledExactlyOnceWith(capability, [channel.port2])
    expect(client.getLocalAudioUrl('song')).toBeNull()

    channel.port1.onmessage!(reply(capability))
    expect(client.getLocalAudioUrl('a/b #?é')).toBe('/__local-beat/audio/a%2Fb%20%23%3F%C3%A9')
    expect(client.getLocalAudioUrl('a/b', 'artwork')).toBe('/__local-beat/artwork/a%2Fb')
    for (const id of ['', '.', '..', '\ud800']) expect(client.getLocalAudioUrl(id)).toBeNull()
    expect(channel.port1.close).toHaveBeenCalledTimes(1)
    expect(channel.port1.onmessage).toBeNull()
    expect(channel.port1.onmessageerror).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    client.initializeLocalAudioSource()
    expect(channels).toHaveLength(1)
  })

  it('waits for a first controller, rejects late replies and immediately invalidates a replaced controller', () => {
    workers.controller = null
    client.initializeLocalAudioSource()
    expect(channels).toHaveLength(0)

    workers.controller = { postMessage: vi.fn() }
    workers.dispatchEvent(new Event('controllerchange'))
    const late = channels[0].port1.onmessage!
    workers.controller = { postMessage: vi.fn() }
    late(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBeNull()
    workers.dispatchEvent(new Event('controllerchange'))
    const second = channels[1]
    late(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBeNull()
    second.port1.onmessage!(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBe('/__local-beat/audio/song')

    workers.controller = null
    expect(client.getLocalAudioUrl('song', 'artwork')).toBeNull()
    workers.dispatchEvent(new Event('controllerchange'))
    expect(channels).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes an unanswered channel immediately on replacement while preserving the new handshake', () => {
    client.initializeLocalAudioSource()
    const old = channels[0].port1
    const lateReply = old.onmessage!
    const lateError = old.onmessageerror!
    workers.controller = { postMessage: vi.fn() }
    workers.dispatchEvent(new Event('controllerchange'))
    expect(old.close).toHaveBeenCalledTimes(1)
    lateError()
    lateReply(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBeNull()
    expect(vi.getTimerCount()).toBe(1)
    channels[1].port1.onmessage!(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBe('/__local-beat/audio/song')
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['timeout', 'wrong reply', 'message error'])('falls back and releases the channel on %s', (reason) => {
    client.initializeLocalAudioSource()
    const port = channels[0].port1
    const late = port.onmessage!
    if (reason === 'timeout') vi.runAllTimers()
    if (reason === 'wrong reply') late(reply({ type: capability }))
    if (reason === 'message error') port.onmessageerror!()
    late(reply(capability))
    expect(client.getLocalAudioUrl('song')).toBeNull()
    expect(port.close).toHaveBeenCalledTimes(1)
    expect(port.onmessage).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes both ports when sending fails before ownership is transferred', () => {
    workers.controller!.postMessage.mockImplementation(() => { throw new Error('Worker stopped') })
    client.initializeLocalAudioSource()
    expect(channels[0].port1.close).toHaveBeenCalledTimes(1)
    expect(channels[0].port2.close).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(client.getLocalAudioUrl('song')).toBeNull()
  })

  it.each(['no worker API', 'no MessageChannel', 'service workers inaccessible'])('allows playback fallback for %s', (reason) => {
    if (reason === 'no worker API') vi.stubGlobal('navigator', {})
    if (reason === 'no MessageChannel') vi.stubGlobal('MessageChannel', undefined)
    if (reason === 'service workers inaccessible') {
      vi.stubGlobal('navigator', { get serviceWorker() { throw new DOMException('Denied', 'SecurityError') } })
    }
    client.initializeLocalAudioSource()
    expect(client.getLocalAudioUrl('song')).toBeNull()
    expect(channels).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
