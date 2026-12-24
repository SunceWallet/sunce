import type { StoredTransaction } from "~Generic/lib/cache-db"
import { delay } from "~Generic/lib/promise"

const PAGE_SIZE = 50
const MAX_RETRIES = 5

// The history functions of cache-db.ts, so either can be passed in
export type HistoryStore = Pick<
  typeof import("~Generic/lib/cache-db"),
  "readHistoryRange" | "readTransactions" | "saveTransactions" | "saveTransactionEffects" | "clearHistory"
>

export interface HistoryPage {
  transactions: StoredTransaction[]
  /** Only true when the client's isEndOfHistory confirmed it */
  endOfHistory: boolean
}

interface Dependencies {
  store: HistoryStore
  fetchPage(
    accountID: string,
    options: { cursor?: string; limit: number; order: "asc" | "desc" }
  ): Promise<HistoryPage>
}

const isHistoryUnavailable = (error: unknown) => (error as Error)?.name === "HistoryUnavailableError"

/**
 * Keeps the saved history of an account one unbroken part of its real history. So it only ever grows at its ends, page
 * by page, and any failure leaves it as it was after the last complete page.
 */
export function createHistorySync({ store, fetchPage }: Dependencies) {
  const running = new Map<string, Promise<unknown>>()

  /** Two at once could both save a page next to a range that the other one has changed */
  function runAlone<T>(accountID: string, action: () => Promise<T>): Promise<T> {
    const result = (running.get(accountID) || Promise.resolve()).then(action)
    // The next one runs whether or not this one fails
    const settled = result.then(
      () => undefined,
      () => undefined
    )
    running.set(accountID, settled)
    settled.then(() => running.get(accountID) === settled && running.delete(accountID))
    return result
  }

  const fetchNewestPage = (accountID: string) => fetchPage(accountID, { limit: PAGE_SIZE, order: "desc" })

  /** Only for an account without saved history */
  async function saveNewestPage(accountID: string, { transactions, endOfHistory }: HistoryPage) {
    // Without transactions there is no oldest one that the end could refer to. Remembering it anyway would make the list
    // look complete once the account has more than one page
    if (transactions.length > 0) {
      await store.saveTransactions(accountID, transactions, { endReached: endOfHistory })
    }
    return transactions.length
  }

  async function extendToNewest(accountID: string, newest: string) {
    let added = 0
    let cursor = newest

    while (true) {
      const { transactions } = await fetchPage(accountID, { cursor, limit: PAGE_SIZE, order: "asc" })
      if (transactions.length > 0) {
        await store.saveTransactions(accountID, transactions)
        added += transactions.length
        cursor = transactions[transactions.length - 1].pagingToken
      }
      if (transactions.length < PAGE_SIZE) {
        return added
      }
    }
  }

  async function syncOnce(accountID: string) {
    const { newest } = await store.readHistoryRange(accountID)

    if (!newest) {
      return { added: await saveNewestPage(accountID, await fetchNewestPage(accountID)), restarted: false }
    }

    try {
      return { added: await extendToNewest(accountID, newest), restarted: false }
    } catch (error) {
      if (!isHistoryUnavailable(error)) {
        throw error
      }
      // No server can fill the gap anymore. Fetched before clearing, as a failure must not cost the saved history
      const page = await fetchNewestPage(accountID)
      await store.clearHistory(accountID)
      return { added: await saveNewestPage(accountID, page), restarted: true }
    }
  }

  async function isSaved(accountID: string, hash: string) {
    const latest = await store.readTransactions(accountID, { limit: PAGE_SIZE })
    return latest.some(transaction => transaction.hash === hash)
  }

  return {
    /** First time: newest page. Later: everything newer than the saved range. `until`: hash that must be included */
    async syncNewer(accountID: string, until?: string): Promise<{ added: number; restarted: boolean }> {
      const total = { added: 0, restarted: false }

      for (let retry = 0; ; retry++) {
        const { added, restarted } = await runAlone(accountID, () => syncOnce(accountID))
        total.added = restarted ? added : total.added + added
        total.restarted = total.restarted || restarted

        if (!until || retry === MAX_RETRIES || (await isSaved(accountID, until))) {
          return total
        }
        // The server is behind. Others may use the history in the meantime
        await delay(500 * 2 ** retry)
      }
    },

    /** One page older than the saved range */
    loadOlder(accountID: string): Promise<{ added: number; endReached: boolean }> {
      return runAlone(accountID, async () => {
        const { endReached, oldest } = await store.readHistoryRange(accountID)

        if (endReached) {
          return { added: 0, endReached }
        }
        if (!oldest) {
          const newestPage = await fetchNewestPage(accountID)
          return { added: await saveNewestPage(accountID, newestPage), endReached: newestPage.endOfHistory }
        }

        try {
          const page = await fetchPage(accountID, { cursor: oldest, limit: PAGE_SIZE, order: "desc" })
          await store.saveTransactions(accountID, page.transactions, { endReached: page.endOfHistory })
          return { added: page.transactions.length, endReached: page.endOfHistory }
        } catch (error) {
          if (isHistoryUnavailable(error)) {
            // The saved history reaches back further than that of any server. That is no reason to delete it, and not
            // saved as the end, because another server may be configured later
            return { added: 0, endReached: true }
          }
          throw error
        }
      })
    }
  }
}
