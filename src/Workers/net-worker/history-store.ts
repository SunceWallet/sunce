import { applyTimeout } from "~Generic/lib/promise"
import { createMemoryHistoryStore } from "../lib/memory-history-store"
import type { HistoryStore } from "./history-sync"

/** Some browsers have a database that never answers */
const TIMEOUT = 5000
const withTimeout = <T>(promise: Promise<T>) => applyTimeout<T, never>(promise, TIMEOUT)

/**
 * Uses the database for accounts that may be saved, and memory for all others, such as those that were just removed.
 * Once the database fails, everything continues in memory until the app restarts.
 */
export function createSavedHistoryStore(
  database: HistoryStore,
  mayBeSaved: (accountID: string) => Promise<boolean>
): HistoryStore {
  const memory = createMemoryHistoryStore()
  const copies = new Map<string, Promise<void>>()
  let isBroken = false

  /** A database that is just full can still be read. Without a copy, there would be a hole after what it has */
  async function copyToMemory(accountID: string) {
    try {
      const reading = Promise.all([
        database.readHistoryRange(accountID),
        database.readTransactions(accountID, { limit: Infinity })
      ])
      const [{ endReached }, transactions] = await withTimeout(reading)
      await memory.saveTransactions(accountID, transactions, { endReached })
    } catch (error) {
      // Starts again with the newest page
    }
  }

  async function run<T>(accountID: string, action: (store: HistoryStore) => Promise<T>): Promise<T> {
    if (!(await mayBeSaved(accountID))) {
      return action(memory)
    }
    if (!isBroken) {
      try {
        return await withTimeout(action(database))
      } catch (error) {
        isBroken = true
      }
    }
    const copy = copies.get(accountID) || copyToMemory(accountID)
    copies.set(accountID, copy)
    await copy
    return action(memory)
  }

  return {
    readHistoryRange: accountID => run(accountID, store => store.readHistoryRange(accountID)),
    readTransactions: (accountID, options) => run(accountID, store => store.readTransactions(accountID, options)),
    saveTransactions: (accountID, transactions, options) =>
      run(accountID, store => store.saveTransactions(accountID, transactions, options)),
    clearHistory: accountID => run(accountID, store => store.clearHistory(accountID)),

    /** Also fails if the transaction is gone, which says nothing about the database */
    async saveTransactionEffects(accountID, pagingToken, effects) {
      const store = isBroken || !(await mayBeSaved(accountID)) ? memory : database
      await store.saveTransactionEffects(accountID, pagingToken, effects)
    }
  }
}
