import PromiseQueue from "p-queue"
import { CustomError } from "~Generic/lib/errors"
import { resolveHorizonEndpointURL } from "~Generic/lib/horizon-servers"

const DEFAULT_TIMEOUT = 5000
const DEFAULT_MAX_INFO_AGE = 60 * 60_000
const MIN_PAUSE = 30_000
const MAX_PAUSE = 5 * 60_000
const REQUESTS_PER_SECOND = 12

export interface HorizonServers {
  mainnet: string[] // preferred server first
  testnet: string[]
}

export interface HorizonReply {
  response: Response
  server: string
  /** From the Latest-Ledger header. Missing on some answers, such as 404 */
  ledger?: number
}

export interface ServerInfo {
  elderLedger: number
  latestLedger: number
  latestLedgerClosedAt: number // unix seconds
}

interface RequestOptions {
  init?: RequestInit
  priority?: number
  timeout?: number
}

type OneServerTask<T> = (
  request: (path: string, options?: RequestOptions) => Promise<HorizonReply>,
  server: string
) => Promise<T>

export interface HorizonClient {
  /** Requests wait until this was called once */
  configure(servers: HorizonServers): void
  /**
   * Tries every server once. With a cursor, only those whose history reaches back to it.
   * If all of them answered and none does, it rejects with a "HistoryUnavailableError".
   */
  request(
    testnet: boolean,
    path: string,
    options?: RequestOptions & { cursor?: string }
  ): Promise<HorizonReply>
  /**
   * For answers that have to fit together. All requests of the task go to one server, chosen as for `request`. If the
   * task fails, it starts again with the next one.
   */
  onOneServer<T>(testnet: boolean, cursor: string | undefined, task: OneServerTask<T>): Promise<T>
  /** For libraries that need a server URL. Tries the next server if the task fails like a dead server */
  withServer<T>(testnet: boolean, task: (server: string) => Promise<T>): Promise<T>
  /** For streams */
  pickServer(testnet: boolean, cursor?: string): Promise<string>
  reportResult(server: string, ok: boolean): void
  /** From the root endpoint, at most `maxAge` ms old. Default: 1 h */
  getServerInfo(server: string, maxAge?: number): Promise<ServerInfo>
  /** May a short page from this server be the end of history? */
  isEndOfHistory(testnet: boolean, server: string): Promise<boolean>
  /** Highest ledger seen so far */
  latestLedger(testnet: boolean): number | undefined
}

/** Cursors look like "123", or "123-1" for effects. "now" has no ledger */
function getCursorLedger(cursor: string | undefined): number | undefined {
  return cursor && cursor !== "now" ? Number(BigInt(cursor.split("-")[0]) / BigInt(2 ** 32)) : undefined
}

const isFailureStatus = (status: number) => status === 429 || status >= 500

/** For errors of other libraries. Those of the Stellar SDK have the parsed body as `response`, if there was one */
function looksLikeDeadServer(error: any): boolean {
  if (error?.response !== undefined) {
    // Horizon always sends its status along. A proxy in front of a dead one does not
    return isFailureStatus(error.response?.status ?? 502)
  }
  if (typeof error?.status === "number") {
    return isFailureStatus(error.status)
  }
  return /failed to fetch|fetch failed|load failed|network|connection|offline|time(d )?out/i.test(String(error?.message))
}

export function createHorizonClient(deps: { fetch?: typeof fetch; now?: () => number } = {}): HorizonClient {
  const fetchFromServer: typeof fetch = deps.fetch || ((input, init) => fetch(input, init))
  const now = deps.now || Date.now

  let servers: HorizonServers = { mainnet: [], testnet: [] }
  let markAsReady: () => void
  const ready = new Promise<void>(resolve => (markAsReady = resolve))

  const queues = new Map<string, PromiseQueue>()
  const pauses = new Map<string, { duration: number; until: number }>()
  const infos = new Map<string, { info: Promise<ServerInfo>; requestedAt: number }>()
  /** The last ones that did not fail */
  const answeredInfos: typeof infos = new Map()
  const latestLedgers: { mainnet?: number; testnet?: number } = {}

  const getServers = (testnet: boolean) => servers[testnet ? "testnet" : "mainnet"]
  const isHealthy = (server: string) => now() >= (pauses.get(server)?.until || 0)

  function getQueue(server: string) {
    const queue = queues.get(server) || new PromiseQueue({ interval: 1000, intervalCap: REQUESTS_PER_SECOND })
    queues.set(server, queue)
    return queue
  }

  function noteLedger(server: string, ledger: number) {
    const network = servers.testnet.includes(server) ? "testnet" : "mainnet"
    latestLedgers[network] = Math.max(latestLedgers[network] || 0, ledger)
  }

  function reportResult(server: string, ok: boolean) {
    if (ok) {
      pauses.delete(server)
    } else if (isHealthy(server)) {
      // Requests that were sent at the same time fail together, and count once
      const previous = pauses.get(server)
      const duration = previous ? Math.min(previous.duration * 2, MAX_PAUSE) : MIN_PAUSE
      pauses.set(server, { duration, until: now() + duration })
    }
  }

  /** The timeout ends when the headers arrive, so a slow download does not look like a dead server */
  async function fetchHeaders(url: string, init: RequestInit, timeout: number) {
    const controller = new AbortController()
    const abort = () => controller.abort()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort()
    }, timeout)
    init.signal?.addEventListener("abort", abort)

    try {
      return await fetchFromServer(url, { ...init, signal: controller.signal })
    } catch (error) {
      throw timedOut ? Error(`${new URL(url).host} did not answer within ${timeout / 1000} s`) : error
    } finally {
      clearTimeout(timer)
    }
  }

  async function send(
    server: string,
    path: string,
    { init = {}, priority = 0, timeout = DEFAULT_TIMEOUT }: RequestOptions
  ): Promise<HorizonReply> {
    await ready
    const url = resolveHorizonEndpointURL(server, path).href

    const response = await getQueue(server).add(
      async () => {
        // The user may have chosen other servers in the meantime
        if (![...servers.mainnet, ...servers.testnet].includes(server)) {
          throw Error(`Not a configured Horizon server: ${server}`)
        }
        if (init.signal?.aborted) {
          throw Error("The request was aborted")
        }

        try {
          return await fetchHeaders(url, init, timeout)
        } catch (error) {
          if (!init.signal?.aborted) {
            reportResult(server, false)
          }
          throw error
        }
      },
      { priority }
    )

    if (isFailureStatus(response.status)) {
      reportResult(server, false)
      const message = `Request to ${url} failed with status ${response.status}`
      throw CustomError("RequestFailedError", message, { target: url, status: response.status, message })
    }
    reportResult(server, true)

    const ledger = Number(response.headers.get("Latest-Ledger")) || undefined
    if (ledger) {
      noteLedger(server, ledger)
    }
    return { response, server, ledger }
  }

  async function fetchServerInfo(server: string): Promise<ServerInfo> {
    const { response } = await send(server, "", {})
    const root = response.ok ? await response.json() : {}
    const info: ServerInfo = {
      elderLedger: root.history_elder_ledger,
      latestLedger: root.history_latest_ledger,
      latestLedgerClosedAt: Date.parse(root.history_latest_ledger_closed_at) / 1000
    }

    if (!Object.values(info).every(Number.isFinite)) {
      throw Error(`${server} does not say which ledgers it has`)
    }
    noteLedger(server, info.latestLedger)
    return info
  }

  function getServerInfo(server: string, maxAge: number = DEFAULT_MAX_INFO_AGE): Promise<ServerInfo> {
    const known = infos.get(server)
    if (known && now() - known.requestedAt < maxAge) {
      return known.info
    }

    const entry = { info: fetchServerInfo(server), requestedAt: now() }
    infos.set(server, entry)
    entry.info.then(
      () => answeredInfos.set(server, entry),
      () => {
        // Never remember a failure, but don't remove a newer entry either. What the server said before is still true
        if (infos.get(server) !== entry) return
        const answered = answeredInfos.get(server)
        if (answered) {
          infos.set(server, answered)
        } else {
          infos.delete(server)
        }
      }
    )
    return entry.info
  }

  /** `attempt` rejects if the server failed, and returns `undefined` if its history does not reach back far enough */
  async function tryServers<T>(
    testnet: boolean,
    cursor: string | undefined,
    attempt: (server: string) => Promise<T | undefined>
  ): Promise<T> {
    await ready
    const ledger = getCursorLedger(cursor)
    const configured = getServers(testnet)
    // The unhealthy ones are the last resort
    const candidates = [...configured.filter(isHealthy), ...configured.filter(server => !isHealthy(server))]
    const errors: unknown[] = []

    for (const server of candidates) {
      try {
        if (ledger !== undefined && (await getServerInfo(server)).elderLedger > ledger) {
          continue
        }
        const result = await attempt(server)
        if (result !== undefined) {
          return result
        }
      } catch (error) {
        errors.push(error)
      }
    }

    if (errors.length > 0) {
      throw errors[0]
    }
    throw candidates.length > 0
      ? CustomError("HistoryUnavailableError", "No Horizon server has the history from this time anymore")
      : Error("No Horizon server is configured")
  }

  function onOneServer<T>(testnet: boolean, cursor: string | undefined, task: OneServerTask<T>) {
    return tryServers(testnet, cursor, async server => {
      let isTooShort = false
      const request = async (path: string, options: RequestOptions = {}) => {
        const reply = await send(server, path, options)
        if (reply.response.status === 410 && getCursorLedger(cursor) !== undefined) {
          // It has removed old history since we asked for its oldest ledger
          infos.delete(server)
          answeredInfos.delete(server)
          isTooShort = true
          throw Error(`${server} does not have the history from this time anymore`)
        }
        return reply
      }

      try {
        return await task(request, server)
      } catch (error) {
        if (isTooShort) return undefined
        throw error
      }
    })
  }

  return {
    configure(newServers) {
      servers = newServers
      markAsReady()
    },

    request(testnet, path, { cursor, ...options } = {}) {
      return onOneServer(testnet, cursor, requestFrom => requestFrom(path, options))
    },

    onOneServer,

    async withServer<T>(testnet: boolean, task: (server: string) => Promise<T>) {
      const run = await tryServers(testnet, undefined, async server => {
        try {
          const result = await task(server)
          reportResult(server, true)
          return { result }
        } catch (error) {
          if (looksLikeDeadServer(error)) {
            reportResult(server, false)
            throw error
          }
          // An answer, even if it is not the expected one
          return { error }
        }
      })

      if ("error" in run) {
        throw run.error
      }
      return run.result
    },

    pickServer(testnet, cursor) {
      return tryServers(testnet, cursor, async server => server)
    },

    reportResult,
    getServerInfo,

    async isEndOfHistory(testnet, server) {
      await ready
      const configured = getServers(testnet)
      if (configured.some(url => !isHealthy(url) && !infos.has(url))) {
        // Asking would take until the timeout, for every short page
        return false
      }

      try {
        const [{ elderLedger }, ...all] = await Promise.all([server, ...configured].map(url => getServerInfo(url)))
        return all.every(info => info.elderLedger >= elderLedger)
      } catch (error) {
        // Some server may have older history, but does not tell
        return false
      }
    },

    latestLedger(testnet) {
      return latestLedgers[testnet ? "testnet" : "mainnet"]
    }
  }
}

export const horizonClient = createHorizonClient()
