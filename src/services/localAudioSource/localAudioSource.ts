const capability = 'local-beat/audio-v1'
const handshakeTimeoutMs = 5000

let serviceWorkers: ServiceWorkerContainer | undefined
let confirmedController: ServiceWorker | null = null
let cancelHandshake: (() => void) | undefined

function checkController(): void {
  cancelHandshake?.()
  confirmedController = null
  const controller = serviceWorkers?.controller
  if (!controller) return

  const { port1, port2 } = new MessageChannel()
  const close = () => {
    if (cancelHandshake !== close) return
    clearTimeout(timeout)
    port1.onmessage = null
    port1.onmessageerror = null
    port1.close()
    cancelHandshake = undefined
  }
  const timeout = setTimeout(close, handshakeTimeoutMs)
  cancelHandshake = close
  port1.onmessage = ({ data }) => {
    if (cancelHandshake !== close) return
    if (data === capability && serviceWorkers?.controller === controller) {
      confirmedController = controller
    }
    close()
  }
  port1.onmessageerror = close
  try {
    controller.postMessage(capability, [port2])
  } catch {
    // Transfer failed, so both ends are still owned by the page.
    port2.close()
    close()
  }
}

export function initializeLocalAudioSource(): void {
  if (serviceWorkers || typeof navigator === 'undefined' || typeof MessageChannel !== 'function') return
  try {
    serviceWorkers = navigator.serviceWorker
  } catch {
    // Sandboxed documents can deny access to the serviceWorker property.
    return
  }
  if (!serviceWorkers) return
  serviceWorkers.addEventListener('controllerchange', checkController)
  checkController()
}

export function getLocalAudioUrl(trackId: string, kind: 'audio' | 'artwork' = 'audio'): string | null {
  if (!confirmedController || serviceWorkers?.controller !== confirmedController) return null
  if (!trackId || trackId === '.' || trackId === '..') return null
  try {
    return `/__local-beat/${kind}/${encodeURIComponent(trackId)}`
  } catch {
    // IDs with an unpaired surrogate cannot be represented as URL segments.
    return null
  }
}
