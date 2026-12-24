import { retryDelay } from "~Generic/lib/retry-delay"
import { handleConnectionState } from "./connection"
import { horizonClient } from "./horizon-client"

const OPEN_TIMEOUT = 5000
/** A connection that ends sooner than this is not reconnected at once */
const SHORT_CONNECTION = 5000
/** Horizon closes idle streams sooner than this, so a stream that is silent for longer may be dead */
const SILENCE_TIMEOUT = 15_000

interface StreamSource {
  testnet: boolean
  /** Called for every connection, with the server to connect to */
  createURL(server: string): string
  /** Where the stream continues, so that only servers with this part of the history are used */
  getCursor?(): string | undefined
}

interface SSEHandlers {
  onUnexpectedError(error: any): void
  onMessage(event: MessageEvent): void
}

/** Returns a function that closes the stream */
export function createReconnectingSSE(source: StreamSource, handlers: SSEHandlers) {
  let eventSource: EventSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Changes with every connection, so that an outdated attempt can notice */
  let currentConnection: object | undefined
  let shortConnections = 0
  let neverOpened = 0

  const disconnect = () => {
    currentConnection = undefined
    clearTimeout(timer)
    eventSource?.close()
  }

  const reconnect = (startedAt: number) => {
    disconnect()
    shortConnections = Date.now() - startedAt < SHORT_CONNECTION ? shortConnections + 1 : 0
    timer = setTimeout(connect, shortConnections > 0 ? retryDelay(shortConnections - 1) : 0)
  }

  const open = async () => {
    disconnect()
    const connection = {}
    currentConnection = connection
    const startedAt = Date.now()
    let server: string

    try {
      server = await horizonClient.pickServer(source.testnet, source.getCursor?.())
    } catch (error) {
      if (currentConnection === connection) {
        reconnect(startedAt)
      }
      return
    }

    if (currentConnection !== connection) {
      return
    }

    let opened = false
    // Closing after it was open is normal, as Horizon closes idle streams
    const handleEnd = () => {
      if (!opened) {
        neverOpened += 1
      }
      if (neverOpened === 2) {
        neverOpened = 0
        horizonClient.reportResult(server, false)
      }
      reconnect(startedAt)
    }

    eventSource = new EventSource(source.createURL(server))
    const waitForEnd = (timeout: number) => {
      clearTimeout(timer)
      timer = setTimeout(handleEnd, timeout)
    }
    eventSource.onopen = () => {
      opened = true
      neverOpened = 0
      waitForEnd(SILENCE_TIMEOUT)
    }
    eventSource.onmessage = event => {
      waitForEnd(SILENCE_TIMEOUT)
      handlers.onMessage(event)
    }
    eventSource.onerror = handleEnd
    waitForEnd(OPEN_TIMEOUT)
  }

  const connect = () => {
    open().catch(handlers.onUnexpectedError)
  }

  const unsubscribeFromConnectionState = handleConnectionState({
    onOnline: () => {
      shortConnections = 0
      connect()
    },
    onOffline: disconnect
  })

  connect()

  return () => {
    unsubscribeFromConnectionState()
    disconnect()
  }
}
