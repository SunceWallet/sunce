import type { StoredHistoryEntry } from "~Generic/lib/cache-db"
import type { HistoryStore } from "../net-worker/history-sync"

interface AccountHistory {
  endReached: boolean
  /** By paging token */
  transactions: Map<string, StoredHistoryEntry>
}

/** For testnet, and for when the database cannot be used. Behaves as the history functions of cache-db.ts */
export function createMemoryHistoryStore(): HistoryStore {
  const accounts = new Map<string, AccountHistory>()

  const getHistory = (accountID: string) =>
    accounts.get(accountID) || { endReached: false, transactions: new Map<string, StoredHistoryEntry>() }

  const newestFirst = (accountID: string) =>
    Array.from(getHistory(accountID).transactions.values()).sort((a, b) =>
      BigInt(a.pagingToken) < BigInt(b.pagingToken) ? 1 : -1
    )

  return {
    async readHistoryRange(accountID) {
      const transactions = newestFirst(accountID)
      return {
        newest: transactions[0]?.pagingToken,
        oldest: transactions[transactions.length - 1]?.pagingToken,
        endReached: getHistory(accountID).endReached
      }
    },

    async readTransactions(accountID, { before, limit }) {
      return newestFirst(accountID)
        .filter(({ pagingToken }) => !before || BigInt(pagingToken) < BigInt(before))
        .slice(0, limit)
    },

    async saveTransactions(accountID, transactions, { endReached = false } = {}) {
      const history = getHistory(accountID)

      transactions.forEach(transaction => history.transactions.set(transaction.pagingToken, transaction))
      accounts.set(accountID, { ...history, endReached: history.endReached || endReached })
    },

    async clearHistory(accountID) {
      accounts.delete(accountID)
    }
  }
}
