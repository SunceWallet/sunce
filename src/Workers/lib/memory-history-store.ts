import type { StoredTransaction } from "~Generic/lib/cache-db"
import type { HistoryStore } from "../net-worker/history-sync"

interface AccountHistory {
  endReached: boolean
  /** By paging token */
  transactions: Map<string, StoredTransaction>
}

/** For testnet, and for when the database cannot be used. Behaves as the history functions of cache-db.ts */
export function createMemoryHistoryStore(): HistoryStore {
  const accounts = new Map<string, AccountHistory>()

  const getHistory = (accountID: string) =>
    accounts.get(accountID) || { endReached: false, transactions: new Map<string, StoredTransaction>() }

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

      for (const transaction of transactions) {
        if (transaction.effects || !history.transactions.has(transaction.pagingToken)) {
          history.transactions.set(transaction.pagingToken, transaction)
        }
      }
      accounts.set(accountID, { ...history, endReached: history.endReached || endReached })
    },

    async saveTransactionEffects(accountID, pagingToken, effects) {
      const { transactions } = getHistory(accountID)
      const transaction = transactions.get(pagingToken)

      if (!transaction) {
        throw Error(`Transaction ${pagingToken} is not saved`)
      }
      transactions.set(pagingToken, { ...transaction, effects })
    },

    async clearHistory(accountID) {
      accounts.delete(accountID)
    }
  }
}
