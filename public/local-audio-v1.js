// Loaded by the app's classic service worker, in the same scope as Workbox.
(() => {
  const protocol = 'local-beat/audio-v1'
  const fileRoute = /^\/__local-beat\/(audio|artwork)\/([^/]+)$/
  const audioTypes = new Map(Object.entries({
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
    ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  }))
  const localHeaders = {
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
  }

  self.addEventListener('message', (event) => {
    if (event.data === protocol) event.ports[0]?.postMessage(protocol)
  })

  // The application owns all schema creation and upgrades.
  function openLibrary() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('local-beat')
      let missing = false
      request.onupgradeneeded = () => {
        missing = true
        request.transaction.abort()
      }
      request.onerror = () => {
        if (missing) resolve(null)
        else reject(request.error)
      }
      request.onsuccess = () => {
        const database = request.result
        database.onversionchange = () => database.close()
        resolve(database)
      }
    })
  }

  async function readTrack(id) {
    const database = await openLibrary()
    if (!database) return undefined
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction('blobs', 'readonly')
        const request = transaction.objectStore('blobs').get(id)
        transaction.oncomplete = () => resolve(request.result)
        transaction.onabort = () => reject(transaction.error)
      })
    } finally {
      database.close()
    }
  }

  function contentType(file, artwork) {
    if (artwork) return file.type.startsWith('image/') ? file.type : 'application/octet-stream'
    if (file.type.startsWith('audio/') || file.type === 'application/ogg') return file.type
    // iOS Files and Android pickers can supply an empty or generic File.type.
    const extension = file.name?.split('.').pop().toLowerCase()
    return audioTypes.get(extension) || 'application/octet-stream'
  }

  function serveFile(file, request, artwork) {
    const size = file.size
    const headers = new Headers(localHeaders)
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Content-Type', contentType(file, artwork))
    headers.set('Content-Length', String(size))
    if (request.method === 'HEAD') return new Response(null, { headers })

    const range = request.headers.get('Range')
    // Without a matching validator If-Range requests receive the complete file.
    // Unknown units and multipart ranges may also be served in full.
    if (!range || !/^bytes=/i.test(range) || range.includes(',') || request.headers.has('If-Range')) {
      return new Response(file, { headers })
    }
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
    if (match && (match[1] || match[2])) {
      const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
      const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
      if (start <= end) {
        headers.set('Content-Length', String(end - start + 1))
        headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
        return new Response(file.slice(start, end + 1), { status: 206, headers })
      }
    }
    headers.set('Content-Length', '0')
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }

  async function respond(request, route) {
    const artwork = route[1] === 'artwork'
    const destination = request.destination
    const origin = request.headers.get('Origin')
    const site = request.headers.get('Sec-Fetch-Site')
    if (request.mode === 'navigate' || (destination && destination !== (artwork ? 'image' : 'audio'))
        || (origin && origin !== self.location.origin) || (site && site !== 'same-origin' && site !== 'none')) {
      return new Response(null, { status: 403, headers: localHeaders })
    }
    let id
    try {
      id = decodeURIComponent(route[2])
    } catch {
      return new Response(null, { status: 400, headers: localHeaders })
    }
    try {
      const record = await readTrack(id)
      if (!record || (artwork && !record.cover)) {
        return new Response(null, { status: 404, headers: localHeaders })
      }
      const file = artwork ? record.cover : record.blob
      return serveFile(file, request, artwork)
    } catch {
      return new Response(null, { status: 503, headers: localHeaders })
    }
  }

  self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'GET' && request.method !== 'HEAD') return
    const url = new URL(request.url)
    if (url.origin !== self.location.origin) return
    const route = fileRoute.exec(url.pathname)
    if (route) event.respondWith(respond(request, route))
  })
})()
