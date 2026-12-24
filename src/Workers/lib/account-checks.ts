import type { Horizon } from "@stellar/stellar-sdk"
import { Observable, Subject } from "observable-fns"
import { retryDelay } from "~Generic/lib/retry-delay"
import { handleConnectionState } from "./connection"

const CHECK_INTERVAL = 60_000
/** For the account on screen while it does not exist, as the user probably waits for its first payment */
const MISSING_ACCOUNT_INTERVAL = 5000
/** For the account on screen after a failed check, as nothing can be sent until one succeeds. 1, 2, 4, 4 … s */
const MAX_VISIBLE_RETRY = 2
const VISIBLE_REFRESH_INTERVAL = 10 * 60_000
/** One transaction causes several effects, which a stream sends one by one */
const STREAM_BATCH_TIME = 100

type Effect = Horizon.ServerApi.EffectRecord

export type AccountEvent =
  /** `ledger`: a server must know it to have the changes */
  | { type: "effects"; effects: Effect[]; ledger: number }
  /** Something may have been missed */
  | { type: "refresh" }

export interface AccountCheck {
  testnet: boolean
  accountID: string
  checkedAt: number
}

interface Dependencies {
  accountExists(testnet: boolean, accountID: string): Promise<boolean>
  /** Only the latest one without a cursor, otherwise those after it, oldest first. `null` if there is no such account */
  fetchEffects(testnet: boolean, accountID: string, cursor?: string): Promise<Effect[] | null>
  onConnectionError(testnet: boolean, error: Error): void
  /** Returns a function that closes the stream */
  openStream(
    testnet: boolean,
    accountID: string,
    handlers: { getCursor(): string | undefined; onEffect(effect: Effect): void; onError(error: Error): void }
  ): () => void
}

interface WatchedAccount {
  readonly testnet: boolean
  readonly accountID: string
  readonly events: Subject<AccountEvent>
  /** When its checks take place, as a part of the interval */
  readonly phase: number
  closeStream?: () => void
  failures: number
  lastRefresh: number
  /** `null` if there is none, `undefined` if the servers do not know, as the account is missing or was idle for long */
  latest?: Effect | null
  runs: number
  state: "unknown" | "missing" | "existing"
  stopped: boolean
  streamed: Effect[]
  timer?: ReturnType<typeof setTimeout>
}

const tokenParts = (effect: Effect) => effect.paging_token.split("-").map(part => BigInt(part))
const ledgerOf = (effect: Effect) => Number(tokenParts(effect)[0] / BigInt(2 ** 32))

function isNewer(effect: Effect, latest: Effect | null | undefined) {
  if (!latest) return true
  const [operation, index] = tokenParts(effect)
  const [latestOperation, latestIndex] = tokenParts(latest)
  return operation === latestOperation ? index > latestIndex : operation > latestOperation
}

/** Notices new effects with one request per account and minute, and at once for the account on screen */
export function createAccountChecks(dependencies: Dependencies) {
  const { accountExists, fetchEffects, onConnectionError, openStream } = dependencies
  const accounts = new Map<string, WatchedAccount>()
  const checks = new Subject<AccountCheck>()
  let isListening = false
  let visible: string | undefined
  let watchedCount = 0

  const createKey = (testnet: boolean, accountID: string) => `${testnet}:${accountID}`
  const isVisible = (account: WatchedAccount) => visible === createKey(account.testnet, account.accountID)

  function reportCheck(testnet: boolean, accountID: string) {
    checks.next({ testnet, accountID, checkedAt: Date.now() })
  }

  function refresh(account: WatchedAccount) {
    account.lastRefresh = Date.now()
    account.events.next({ type: "refresh" })
  }

  function announce(account: WatchedAccount, effects: Effect[]) {
    const newEffects = effects.filter(effect => isNewer(effect, account.latest))

    if (newEffects.length > 0 && !account.stopped) {
      const latest = newEffects[newEffects.length - 1]
      account.latest = latest
      account.lastRefresh = Date.now()
      account.events.next({ type: "effects", effects: newEffects, ledger: ledgerOf(latest) })
    }
  }

  function updateStream(account: WatchedAccount) {
    const { latest } = account
    // This one is missing in the SDK's types
    const isRemoved = (latest?.type as string) === "account_removed"
    // Servers answer 404 if they do not know the account, which would count as a failure
    const isNeeded = isVisible(account) && !account.stopped && latest !== undefined && !isRemoved

    if (!isNeeded) {
      account.closeStream?.()
      account.closeStream = undefined
    } else if (!account.closeStream) {
      account.closeStream = openStream(account.testnet, account.accountID, {
        getCursor: () => (account.streamed[account.streamed.length - 1] || account.latest)?.paging_token,
        onEffect(effect) {
          account.streamed.push(effect)

          if (account.streamed.length === 1) {
            setTimeout(() => {
              announce(account, account.streamed.splice(0))
              updateStream(account)
            }, STREAM_BATCH_TIME)
          }
        },
        onError(error) {
          onConnectionError(account.testnet, error)
          account.closeStream?.()
          // The next check opens another one
          account.closeStream = undefined
        }
      })
    }
  }

  async function lookForChanges(account: WatchedAccount) {
    const { accountID, testnet } = account
    let exists = account.state === "existing"

    if (account.state === "missing") {
      exists = await accountExists(testnet, accountID)
    }
    if (account.state !== "missing" || exists) {
      const page = await fetchEffects(testnet, accountID)
      exists = exists || page !== null || (await accountExists(testnet, accountID))

      const latest = page?.[0]
      const wasMissing = account.state !== "existing"

      if (latest && isNewer(latest, account.latest)) {
        const { paging_token: cursor } = account.latest || {}
        // It fails if the servers have removed that part of the history, and a server that is behind has none
        const missed = cursor && (await fetchEffects(testnet, accountID, cursor).catch(() => null))
        announce(account, missed && missed.length > 0 ? missed : [latest])
      } else {
        if (page && !account.latest) {
          account.latest = null
        }
        const isDue = isVisible(account) && Date.now() - account.lastRefresh >= VISIBLE_REFRESH_INTERVAL
        // Also for the first check of a missing account, as the UI may show what was saved before it was removed
        if (account.state === "unknown" || (exists && (wasMissing || isDue))) {
          refresh(account)
        }
      }
    }
    account.state = exists ? "existing" : "missing"
    updateStream(account)
    reportCheck(testnet, accountID)
  }

  /** `spreadNext` if many accounts are checked at the same time, so that this does not repeat every minute */
  async function check(account: WatchedAccount, spreadNext = false) {
    clearTimeout(account.timer)
    const run = ++account.runs
    const isFirst = account.state === "unknown"

    if (navigator.onLine !== false || isFirst) {
      try {
        await lookForChanges(account)
        account.failures = 0
      } catch (error) {
        // Not every time, as every account would show a message once a minute
        if (++account.failures === 2 && navigator.onLine !== false && !account.stopped) {
          onConnectionError(account.testnet, error as Error)
        }
      }
    }
    if (account.stopped || account.runs !== run) return

    const interval =
      account.failures > 0
        ? retryDelay(Math.min(account.failures - 1, isVisible(account) ? MAX_VISIBLE_RETRY : Infinity))
        : account.state === "missing" && isVisible(account)
        ? MISSING_ACCOUNT_INTERVAL
        : isFirst || spreadNext
        ? CHECK_INTERVAL * account.phase
        : CHECK_INTERVAL
    account.timer = setTimeout(() => check(account), interval)
  }

  function refreshNow(account: WatchedAccount) {
    if (account.state === "existing") {
      refresh(account)
    }
    check(account)
  }

  function handleOnline() {
    accounts.forEach(account => {
      if (isVisible(account)) {
        refreshNow(account)
      } else {
        // The UI does not trust the data from before any more
        check(account, true)
      }
    })
  }

  return {
    checks: () => Observable.from(checks),

    /** To be called after each successful fetch of an account */
    reportCheck,

    refresh(testnet: boolean, accountID: string) {
      const account = accounts.get(createKey(testnet, accountID))
      // Not if the first check is still running. And each button of a dialog may ask for the same refresh
      const isUseful = account && (account.state !== "unknown" || account.failures > 0)
      if (account && isUseful && Date.now() - account.lastRefresh > 1000) {
        refreshNow(account)
      }
    },

    /** Completes what `watch` returned. Those who still need an account have to watch it again */
    reset() {
      accounts.forEach(account => {
        account.stopped = true
        clearTimeout(account.timer)
        updateStream(account)
        account.events.complete()
      })
      accounts.clear()
    },

    setVisible(testnet: boolean, accountID: string | null) {
      const previous = visible
      visible = accountID === null ? undefined : createKey(testnet, accountID)

      if (visible !== previous) {
        accounts.forEach(updateStream)
        const account = visible && accounts.get(visible)
        // The first check is still running otherwise
        if (account && account.state !== "unknown") {
          refreshNow(account)
        }
      }
    },

    /**
     * Never fails, and announces the latest effect at first.
     * shortcut: accounts are checked until the next reset, stop earlier once the UI unsubscribes from their data
     */
    watch(testnet: boolean, accountID: string): Observable<AccountEvent> {
      return new Observable<AccountEvent>(observer => {
        const key = createKey(testnet, accountID)
        let account = accounts.get(key)

        if (!account) {
          account = {
            testnet,
            accountID,
            events: new Subject(),
            failures: 0,
            lastRefresh: 0,
            // Multiples of the golden ratio spread any number of accounts evenly
            phase: (++watchedCount * 0.618034) % 1,
            runs: 0,
            state: "unknown",
            stopped: false,
            streamed: []
          }
          accounts.set(key, account)
          check(account)
        }
        if (!isListening) {
          isListening = true
          handleConnectionState({ onOnline: handleOnline })
        }

        const subscription = account.events.subscribe(observer)
        // Otherwise the first check is still running, and will announce something
        if (account.state !== "unknown") {
          observer.next({ type: "refresh" })
        }
        return () => subscription.unsubscribe()
      })
    }
  }
}
