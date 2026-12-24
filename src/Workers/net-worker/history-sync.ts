import type { LoadedHistoryPage } from "./history-page"

const PAGE_SIZE = 50

// The history functions of cache-db.ts, so either can be passed in
export type HistoryStore = Pick<
  typeof import("~Generic/lib/cache-db"),
  "readHistoryRange" | "readTransactions" | "saveTransactions" | "clearHistory"
>

export type HistoryPage = Pick<LoadedHistoryPage, "endOfHistory" | "entries" | "moreAvailable">

interface PageOptions {
  cursor?: string
  limit: number
  order: "asc" | "desc"
  /** When the sync started. What the servers knew before is too old for it */
  startedAt: number
}

interface Dependencies {
  store: HistoryStore
  fetchPage(accountID: string, options: PageOptions): Promise<HistoryPage>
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

  const fetchNewestPage = (accountID: string) =>
    fetchPage(accountID, { limit: PAGE_SIZE, order: "desc", startedAt: Date.now() })

  /** Only for an account without saved history */
  async function saveNewestPage(accountID: string, { entries, endOfHistory }: HistoryPage) {
    // Without entries there is no oldest one that the end could refer to. Remembering it anyway would make the list
    // look complete once the account has more than one page
    if (entries.length > 0) {
      await store.saveTransactions(accountID, entries, { endReached: endOfHistory })
    }
    return entries.length
  }

  async function extendToNewest(accountID: string, newest: string) {
    const startedAt = Date.now()
    let added = 0
    let cursor = newest

    while (true) {
      const page = await fetchPage(accountID, { cursor, limit: PAGE_SIZE, order: "asc", startedAt })
      if (page.entries.length > 0) {
        await store.saveTransactions(accountID, page.entries)
        added += page.entries.length
        cursor = page.entries[page.entries.length - 1].pagingToken
      }
      if (!page.moreAvailable) {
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

  return {
    /** First time: newest page. Later: everything newer than the saved range */
    syncNewer(accountID: string): Promise<{ added: number; restarted: boolean }> {
      return runAlone(accountID, () => syncOnce(accountID))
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
          const options = { cursor: oldest, limit: PAGE_SIZE, order: "desc" as const, startedAt: Date.now() }
          const page = await fetchPage(accountID, options)
          await store.saveTransactions(accountID, page.entries, { endReached: page.endOfHistory })
          return { added: page.entries.length, endReached: page.endOfHistory }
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
