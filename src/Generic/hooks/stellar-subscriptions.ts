// tslint:disable:no-shadowed-variable

import { flatMap, ObservableLike } from "observable-fns"
import React from "react"
import { Asset, Horizon } from "@stellar/stellar-sdk"
import { Account } from "~App/contexts/accounts"
import type { TransactionsPage } from "~Workers/net-worker/stellar-network"
import { AccountData, prepareAccountData } from "../lib/account"
import type { StoredHistoryEntry } from "../lib/cache-db"
import { markLoaded } from "../lib/confirmed-accounts"
import { decodeTransaction } from "../lib/history-transaction"
import { FixedOrderbookRecord } from "../lib/orderbook"
import { Page } from "../lib/fetch-until"
import { getExactAmounts } from "../lib/paymentSummary"
import { stringifyAsset } from "../lib/stellar"
import { mapSuspendables } from "../lib/suspense"
import {
  accountDataCache,
  accountOpenOrdersCache,
  accountTransactionsCache,
  orderbookCache,
  resetNetworkCaches,
  OfferHistory,
  TransactionHistory,
  HistoryRow
} from "./_caches"
import { loadAccountData, loadOpenOrders } from "./saved-account-data"
import { useHorizonURLs } from "./stellar"
import { useDebouncedState, useForceRerender } from "./util"
import { observeNetWorker, useNetWorker } from "./workers"

/** The rows of one transaction: its own one, and one for each pair of assets that it traded with orders of the account */
function createRows(accountID: string, testnet: boolean, entry: StoredHistoryEntry): HistoryRow[] {
  const { createdAt, effects, pagingToken, transaction } = entry
  const decodedTx = transaction && decodeTransaction(transaction.envelopeXdr, testnet)
  const { fills, payments, total } = getExactAmounts(accountID, effects, decodedTx)
  const base = { created_at: createdAt, paging_token: pagingToken }

  const fillRows = fills.map(fill => ({
    ...base,
    fill,
    key: [pagingToken, stringifyAsset(fill.sold.asset), stringifyAsset(fill.bought.asset)].join()
  }))
  if (!transaction || !decodedTx) return fillRows

  const exactPaymentSummary = total.length > 0 ? total : undefined
  return [
    { ...base, decodedTx, effects, exactPaymentSummary, hash: transaction.hash, key: pagingToken, payments },
    ...fillRows
  ]
}

function prepareTransactions(accountID: string, testnet: boolean, page: TransactionsPage): TransactionHistory {
  return {
    olderTransactionsAvailable: page.olderTransactionsAvailable,
    transactions: page.transactions.flatMap(entry => createRows(accountID, testnet, entry))
  }
}

function useDataSubscriptions<DataT, UpdateT>(
  reducer: (prev: DataT, update: UpdateT) => DataT,
  items: { get(): DataT; set(value: DataT): void; observe(): ObservableLike<UpdateT> }[]
): DataT[] {
  const unfinishedFetches: Promise<DataT>[] = []
  const [, setRefreshCounter] = useDebouncedState(0, 100)
  const mainnetServers = useHorizonURLs(false)

  const currentDataSets = mapSuspendables(items, item => item.get())

  if (unfinishedFetches.length > 0) {
    throw unfinishedFetches.length === 1 ? unfinishedFetches[0] : Promise.all(unfinishedFetches)
  }

  React.useEffect(() => {
    let unmounted = false

    items.forEach(item => {
      item.observe().subscribe({
        next(update) {
          item.set(reducer(item.get(), update))
          if (!unmounted) {
            setRefreshCounter(counter => counter + 1)
          }
        },
        error(error) {
          // tslint:disable-next-line
          console.error(error)
        }
      })
    })

    return () => {
      unmounted = true
      // Don't unsubscribe to prevent missing updates (related to #1088)
      // subscriptions.forEach(subscription => unsubscribe(subscription))
    }
    // Changing the servers ends all subscriptions
  }, [reducer, items, mainnetServers, setRefreshCounter])

  return currentDataSets as DataT[]
}

function useDataSubscription<DataT, UpdateT>(
  reducer: (prev: DataT, update: UpdateT) => DataT,
  get: () => DataT,
  set: (value: DataT) => void,
  observe: () => ObservableLike<UpdateT>
): DataT {
  const items = React.useMemo(() => [{ get, set, observe }], [get, set, observe])
  return useDataSubscriptions(reducer, items)[0]
}

function applyAccountDataUpdate(prev: AccountData, next: AccountData): AccountData {
  // We ignore `prev` here
  return next
}

export function useLiveAccountDataSet(accountIDs: string[], testnet: boolean): AccountData[] {
  const items = React.useMemo(
    () =>
      accountIDs.map(accountID => {
        const selector = [testnet, accountID] as const

        return {
          get() {
            return accountDataCache.get(selector) || loadAccountData(testnet, accountID)
          },
          set(updated: AccountData) {
            accountDataCache.set(selector, updated)
            markLoaded(testnet, accountID)
          },
          observe() {
            return accountDataCache.observe(selector, () =>
              observeNetWorker(netWorker =>
                netWorker
                  .subscribeToAccount(testnet, accountID)
                  .map(({ account }) => prepareAccountData(accountID, account))
              )
            )
          }
        }
      }),
    [accountIDs, testnet]
  )

  return useDataSubscriptions(applyAccountDataUpdate, items)
}

export function useLiveAccountData(accountID: string, testnet: boolean): AccountData {
  return useLiveAccountDataSet([accountID], testnet)[0]
}

function applyAccountOffersUpdate(prev: OfferHistory, next: Horizon.ServerApi.OfferRecord[]): OfferHistory {
  // We ignore `prev` here
  return { offers: next }
}

/** All of them, newest first */
export function useLiveAccountOffers(accountID: string, testnet: boolean): OfferHistory {
  const { get, set, observe } = React.useMemo(() => {
    const selector = [testnet, accountID] as const
    return {
      get() {
        return accountOpenOrdersCache.get(selector) || loadOpenOrders(testnet, accountID)
      },
      set(updated: OfferHistory) {
        accountOpenOrdersCache.set(selector, updated)
      },
      observe() {
        return observeNetWorker(netWorker => netWorker.subscribeToOpenOrders(testnet, accountID))
      }
    }
  }, [accountID, testnet])

  return useDataSubscription(applyAccountOffersUpdate, get, set, observe)
}

type EffectHandler = (account: Account, effect: Horizon.ServerApi.EffectRecord) => void

export function useLiveAccountEffects(accounts: Account[], handler: EffectHandler) {
  const netWorker = useNetWorker()
  const mainnetServers = useHorizonURLs(false)

  React.useEffect(() => {
    const subscriptions = accounts.map(account => {
      const observable = netWorker.subscribeToAccountEffects(account.testnet, account.accountID)
      const subscription = observable.subscribe(effect => effect && handler(account, effect))
      return subscription
    })

    return () => subscriptions.forEach(subscription => subscription.unsubscribe())
    // Changing the servers ends all subscriptions
  }, [accounts, handler, mainnetServers, netWorker])
}

function applyOrderbookUpdate(prev: FixedOrderbookRecord, next: FixedOrderbookRecord) {
  // Ignoring `prev` here
  return next
}

export function useLiveOrderbook(selling: Asset, buying: Asset, testnet: boolean): FixedOrderbookRecord {
  const netWorker = useNetWorker()

  const { get, set, observe } = React.useMemo(() => {
    const selector = [testnet, selling, buying] as const
    return {
      get() {
        return (
          orderbookCache.get(selector) ||
          orderbookCache.suspend(selector, () =>
            netWorker.fetchOrderbookRecord(testnet, stringifyAsset(selling), stringifyAsset(buying))
          )
        )
      },
      set(updated: FixedOrderbookRecord) {
        orderbookCache.set(selector, updated)
      },
      observe() {
        return netWorker.subscribeToOrderbook(testnet, stringifyAsset(selling), stringifyAsset(buying))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stringifyAsset(buying), netWorker, stringifyAsset(selling), testnet])

  return useDataSubscription(applyOrderbookUpdate, get, set, observe)
}

const TRANSACTIONS_LIMIT = 15

type TransactionsUpdate = TransactionHistory & { continuesList: boolean }

function applyAccountTransactionsUpdate(prev: TransactionHistory, update: TransactionsUpdate): TransactionHistory {
  const { continuesList, ...history } = update
  if (!continuesList) return history

  // Every component that shows the list applies the same update
  const added = history.transactions.filter(({ key }) => !prev.transactions.some(row => row.key === key))
  return added.length > 0 ? { ...prev, transactions: [...added, ...prev.transactions] } : prev
}

/** The newest ones that are stored on the device. Only waits for the servers if there are none */
export function useLiveRecentTransactions(accountID: string, testnet: boolean): TransactionHistory {
  const netWorker = useNetWorker()

  const { get, set, observe } = React.useMemo(() => {
    const limit = TRANSACTIONS_LIMIT
    const selector = [testnet, accountID] as const
    return {
      get() {
        return (
          accountTransactionsCache.get(selector) ||
          accountTransactionsCache.suspend(selector, async () =>
            prepareTransactions(accountID, testnet, await netWorker.fetchAccountHistory(testnet, accountID, { limit }))
          )
        )
      },
      set(updated: TransactionHistory) {
        accountTransactionsCache.set(selector, updated)
      },
      observe() {
        return netWorker.subscribeToAccountTransactions(testnet, accountID).pipe(
          flatMap(async function*(): AsyncIterableIterator<TransactionsUpdate> {
            const after = accountTransactionsCache.get(selector)?.transactions[0]?.paging_token
            const newer = await netWorker.fetchNewerHistory(testnet, accountID, { after, limit })
            yield { ...prepareTransactions(accountID, testnet, newer), continuesList: newer.continuesList }
          })
        )
      }
    }
  }, [accountID, netWorker, testnet])

  return useDataSubscription(applyAccountTransactionsUpdate, get, set, observe)
}

/** Loads up to `limit` at once if they are stored on the device, or one page from the servers */
export function useOlderTransactions(accountID: string, testnet: boolean, limit: number = TRANSACTIONS_LIMIT) {
  const forceRerender = useForceRerender()
  const netWorker = useNetWorker()

  const fetchMoreTransactions = React.useCallback(
    async function fetchMoreTransactions(): Promise<Page<HistoryRow>> {
      const selector = [testnet, accountID] as const
      const getShown = () => accountTransactionsCache.get(selector)?.transactions || []
      const getOldest = () => getShown()[getShown().length - 1]?.paging_token

      const before = getOldest()
      const page = await netWorker.fetchAccountHistory(testnet, accountID, { before, limit })

      if (getOldest() !== before) {
        // The list was replaced in the meantime, so there would be a hole before these
        return { items: [], moreAvailable: true }
      }
      const { olderTransactionsAvailable, transactions } = prepareTransactions(accountID, testnet, page)
      // New transactions may have arrived in the meantime
      accountTransactionsCache.set(selector, {
        olderTransactionsAvailable,
        transactions: [...getShown(), ...transactions]
      })

      // hacky…
      forceRerender()
      return { items: transactions, moreAvailable: olderTransactionsAvailable }
    },
    [accountID, forceRerender, limit, netWorker, testnet]
  )

  return fetchMoreTransactions
}

export function useNetworkCacheReset() {
  return resetNetworkCaches
}
