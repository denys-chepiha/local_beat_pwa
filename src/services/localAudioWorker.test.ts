// Core
import { Blob as NativeBlob } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const script = readFileSync(resolve(__dirname, '../../public/local-audio-v1.js'), 'utf8')
const origin = 'https://local-beat.test'
const trackPath = '/__local-beat/audio/track%201'
let storage: IDBFactory
let worker: EventTarget

beforeEach(() => {
  storage = new IDBFactory()
  worker = Object.assign(new EventTarget(), { location: new URL(origin) })
  runInNewContext(script, { self: worker, indexedDB: storage, URL, Headers, Response })
})

function seedLibrary(records: object[], store = 'blobs'): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = storage.open('local-beat', 4)
    open.onupgradeneeded = () => open.result.createObjectStore(store, { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const database = open.result
      const transaction = database.transaction(store, 'readwrite')
      for (const record of records) transaction.objectStore(store).put(record)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
      database.close()
    }
  })
}

function dispatch(request: Request): Promise<Response> | undefined {
  let response: Promise<Response> | undefined
  worker.dispatchEvent(Object.assign(new Event('fetch'), {
    request,
    respondWith(value: Promise<Response>) { response = value },
  }))
  return response
}

function fetchFile(path = trackPath, init?: RequestInit): Promise<Response> {
  const response = dispatch(new Request(new URL(path, origin), init))
  if (!response) throw new Error(`Unhandled fetch: ${path}`)
  return response
}

describe('local audio service worker', () => {
  const song = { id: 'track 1', blob: new NativeBlob(['0123456789'], { type: 'audio/mpeg' }) }

  it('confirms only the supported protocol over the caller’s message port', () => {
    const port = { postMessage: vi.fn() }
    for (const data of ['anything', 'local-beat/audio-v1']) {
      worker.dispatchEvent(Object.assign(new Event('message'), { data, ports: [port] }))
    }
    expect(port.postMessage.mock.calls).toEqual([['local-beat/audio-v1']])
  })

  it('serves stored track bytes and headers without caching or retaining the database connection', async () => {
    await seedLibrary([song])
    const response = await fetchFile()
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(response.headers.get('Content-Length')).toBe('10')
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(await response.text()).toBe('0123456789')
    await new Promise<void>((resolve, reject) => {
      const deletion = storage.deleteDatabase('local-beat')
      deletion.onblocked = () => reject(new Error('Media worker still owns an open connection'))
      deletion.onerror = () => reject(deletion.error)
      deletion.onsuccess = () => resolve()
    })
  })

  it.each([
    ['bytes=0-1', '01', 'bytes 0-1/10'],
    ['bytes=0-0', '0', 'bytes 0-0/10'],
    ['bytes=3-5', '345', 'bytes 3-5/10'],
    ['bytes=8-', '89', 'bytes 8-9/10'],
    ['bytes=-3', '789', 'bytes 7-9/10'],
    ['bytes=-20', '0123456789', 'bytes 0-9/10'],
    ['bytes=8-999999999999999999999999', '89', 'bytes 8-9/10'],
  ])('serves the requested bytes for %s', async (range, body, contentRange) => {
    await seedLibrary([song])
    const response = await fetchFile(trackPath, { headers: { Range: range } })
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe(contentRange)
    expect(response.headers.get('Content-Length')).toBe(String(body.length))
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg')
    expect(await response.text()).toBe(body)
  })

  it.each(['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=-', 'bytes=bad'])('rejects %s', async (range) => {
    await seedLibrary([song])
    const response = await fetchFile(trackPath, { headers: { Range: range } })
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */10')
    expect(await response.text()).toBe('')
  })

  it('returns full headers for HEAD and full bytes for unsupported ranges', async () => {
    await seedLibrary([song])
    const head = await fetchFile(trackPath, { method: 'HEAD', headers: { Range: 'bytes=3-' } })
    expect(head.status).toBe(200)
    expect(head.headers.get('Content-Length')).toBe('10')
    expect(await head.text()).toBe('')
    for (const range of ['pages=1-2', 'bytes=0-1,5-6']) {
      const response = await fetchFile(trackPath, { headers: { Range: range } })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('0123456789')
    }
  })

  it('serves embedded artwork with its stored MIME type and reports missing covers', async () => {
    const cover = new NativeBlob(['cover bytes'], { type: 'image/png' })
    await seedLibrary([song, { ...song, id: 'illustrated', cover }])
    const artwork = await fetchFile('/__local-beat/artwork/illustrated')
    expect(artwork.status).toBe(200)
    expect(artwork.headers.get('Content-Type')).toBe('image/png')
    expect(artwork.headers.get('Cache-Control')).toBe('no-store')
    expect(await artwork.text()).toBe('cover bytes')
    expect((await fetchFile('/__local-beat/artwork/track%201')).status).toBe(404)
  })

  it('reports missing records without creating a database and distinguishes storage failure', async () => {
    expect((await fetchFile()).status).toBe(404)
    expect(await storage.databases()).toEqual([])
    await seedLibrary([], 'unexpected-schema')
    expect((await fetchFile()).status).toBe(503)
  })

  it('handles empty files, missing tracks and malformed URL encoding', async () => {
    await seedLibrary([{ ...song, blob: new NativeBlob([]) }])
    const empty = await fetchFile()
    expect(empty.headers.get('Content-Length')).toBe('0')
    expect(await empty.text()).toBe('')
    const range = await fetchFile(trackPath, { headers: { Range: 'bytes=0-' } })
    expect(range.status).toBe(416)
    expect(range.headers.get('Content-Range')).toBe('bytes */0')
    expect((await fetchFile('/__local-beat/audio/missing')).status).toBe(404)
    expect((await fetchFile('/__local-beat/audio/%zz')).status).toBe(400)
  })

  it('ignores other origins, paths and methods, and rejects foreign or executable uses of local bytes', async () => {
    expect(dispatch(new Request('https://other.test' + trackPath))).toBeUndefined()
    expect(dispatch(new Request(origin + '/home'))).toBeUndefined()
    expect(dispatch(new Request(origin + trackPath, { method: 'POST' }))).toBeUndefined()
    for (const headers of [new Headers({ Origin: 'https://other.test' }), new Headers({ 'Sec-Fetch-Site': 'cross-site' })]) {
      expect((await fetchFile(trackPath, { headers })).status).toBe(403)
    }
    for (const destination of ['script', 'worker', 'document', 'iframe']) {
      const request = new Request(origin + trackPath)
      Object.defineProperty(request, 'destination', { value: destination })
      expect((await dispatch(request))?.status).toBe(403)
    }
    const navigation = new Request(origin + trackPath)
    Object.defineProperty(navigation, 'mode', { value: 'navigate' })
    expect((await dispatch(navigation))?.status).toBe(403)
    expect(await storage.databases()).toEqual([])
  })
})
