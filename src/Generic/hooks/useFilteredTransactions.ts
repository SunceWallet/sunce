import React from "react"
import { trackError } from "~App/contexts/notifications"
import { fetchUntil } from "../lib/fetch-until"
import { DecodedTransactionResponse } from "./_caches"
import { useLiveRecentTransactions, useOlderTransactions } from "./stellar-subscriptions"

const limit = 15

function useFilteredTransactions(
  accountId: string,
  testnet: boolean,
  filter: (txs: DecodedTransactionResponse[]) => DecodedTransactionResponse[]
) {
  const { transactions, olderTransactionsAvailable } = useLiveRecentTransactions(accountId, testnet)
  const fetchPage = useOlderTransactions(accountId, testnet)
  const txs = React.useMemo(() => filter(transactions), [transactions, filter])
  const loadingRef = React.useRef<{ accountId: string; promise: Promise<void> } | undefined>()

  const fetchMoreTransactions = React.useCallback(
    (count: number = 0): Promise<void> => {
      // Every loaded page re-renders and gets here again, while the first call is still loading
      if (loadingRef.current?.accountId === accountId) {
        return loadingRef.current.promise
      }

      const promise = fetchUntil(limit - count, fetchPage, filter)
        .catch(trackError)
        .then(() => {
          if (loadingRef.current?.promise === promise) {
            loadingRef.current = undefined
          }
        })
      loadingRef.current = { accountId, promise }
      return promise
    },
    [accountId, fetchPage, filter]
  )

  React.useEffect(() => {
    if (txs.length < limit && olderTransactionsAvailable) {
      fetchMoreTransactions(txs.length)
    }
    // Only new transactions are a reason to load more, or a failed request would be repeated right away
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txs])

  return {
    olderTransactionsAvailable,
    transactions: txs,
    fetchMoreTransactions
  }
}

export default useFilteredTransactions
