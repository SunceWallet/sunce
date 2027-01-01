import { TransferServerInfo } from "@suncewallet/stellar-transfer"
import { multicast, Observable, ObservableLike } from "observable-fns"
import { Asset, Horizon, Transaction } from "@stellar/stellar-sdk"
import { trackError } from "~App/contexts/notifications"
import { AccountData } from "../lib/account"
import type { BalanceEffect } from "../lib/cache-db"
import { FixedOrderbookRecord } from "../lib/orderbook"
import { OrderFill, PaymentSummary } from "../lib/paymentSummary"
import { stringifyAsset } from "../lib/stellar"
import { AccountRecord } from "../lib/stellar-expert"
import { AssetRecord } from "../lib/stellar-ticker"

const ERROR_LIFETIME = 1000
const loadErrors = new WeakSet<object>()

/** True for errors that came from a cache's fetcher, as opposed to bugs */
export function isLoadError(error: unknown): boolean {
  return typeof error === "object" && error !== null && loadErrors.has(error)
}

export function createCache<SelectorT, DataT, UpdateT>(
  createCacheKey: (selector: SelectorT) => string
) {
  const values = new Map<string, DataT>()
  const fetchs = new Map<string, Promise<DataT>>()
  const errors = new Map<string, { error: Error; expiresAt: number }>()
  const observables = new Map<string, Observable<UpdateT>>()

  const cache = {
    clear() {
      values.clear()
      // A finished fetch would never be started again, and `suspend` would throw its promise forever
      fetchs.clear()
      errors.clear()
      observables.clear()
    },
    get(selector: SelectorT) {
      return values.get(createCacheKey(selector))
    },
    has(selector: SelectorT) {
      return values.has(createCacheKey(selector))
    },
    set(selector: SelectorT, value: DataT) {
      if (!value) {
        throw Error(
          "Trying to set a cache item value to something falsy. " +
            "This will break `cache.get() || cache.suspend()` calls to the cache."
        )
      }

      values.set(createCacheKey(selector), value)
    },
    suspend(selector: SelectorT, fetcher: () => Promise<DataT>): never {
      const cacheKey = createCacheKey(selector)
      let loading = fetchs.get(cacheKey)
      const failure = errors.get(cacheKey)

      if (failure && Date.now() < failure.expiresAt) {
        // Important to re-throw the error synchronously, so it gets caught by the next
        // error boundary, not React.Suspense, to prevent endless re-render loops
        throw failure.error
      }

      if (!loading) {
        loading = fetcher().then(
          value => {
            cache.set(selector, value)
            errors.delete(cacheKey)
            return value
          },
          error => {
            if (typeof error === "object" && error !== null) {
              loadErrors.add(error)
            }
            // Don't show another message for every retry
            if (!errors.has(cacheKey)) {
              trackError(error)
            }
            errors.set(cacheKey, { error, expiresAt: Date.now() + ERROR_LIFETIME })
            fetchs.delete(cacheKey)
            throw error
          }
        )
        fetchs.set(cacheKey, loading)
      }

      // React Suspense: Throw the loading promise, so React knows we are waiting
      throw loading
    },
    observe(selector: SelectorT, observe: () => ObservableLike<UpdateT>) {
      const cacheKey = createCacheKey(selector)
      const cached = observables.get(cacheKey)

      if (cached) {
        return cached
      } else {
        // Multicast it, so we re-use the existing subscription
        // instead of setting up listeners over and over again
        const multicasted = multicast(observe())
        // TODO: Check if this value is actually newer than the old one
        observables.set(cacheKey, multicasted)
        return multicasted
      }
    }
  }
  return cache
}

function createAccountCacheKey([testnet, accountID]: readonly [boolean, string]) {
  return `${testnet}:${accountID}`
}

function createAssetPairCacheKey([testnet, selling, buying]: readonly [boolean, Asset, Asset]) {
  return `${testnet}:${stringifyAsset(selling)}:${stringifyAsset(buying)}`
}

interface HistoryRowBase {
  created_at: string
  /** One transaction can have several rows, with the same paging token */
  key: string
  paging_token: string
}

export interface DecodedTransactionResponse extends HistoryRowBase {
  decodedTx: Transaction
  effects: BalanceEffect[]
  /** Missing if it adds up to nothing, such as for a payment to self */
  exactPaymentSummary?: PaymentSummary
  hash: string
  /** Those of `exactPaymentSummary` without the trades of own orders */
  payments: PaymentSummary
}

/** An order of the account that was filled by the transaction of somebody else */
export interface OrderFillResponse extends HistoryRowBase {
  fill: OrderFill
}

export type HistoryRow = DecodedTransactionResponse | OrderFillResponse

export interface TransactionHistory {
  olderTransactionsAvailable: boolean
  transactions: HistoryRow[]
}

export interface OfferHistory {
  offers: Horizon.ServerApi.OfferRecord[]
}

export const accountDataCache = createCache<readonly [boolean, string], AccountData, AccountData>(
  createAccountCacheKey
)

export const accountHomeDomainCache = createCache<
  readonly [boolean, string],
  [string] | [],
  AccountData["home_domain"]
>(createAccountCacheKey)

export const accountOpenOrdersCache = createCache<
  readonly [boolean, string],
  OfferHistory,
  Horizon.ServerApi.OfferRecord[]
>(createAccountCacheKey)

export const accountTransactionsCache = createCache<
  readonly [boolean, string],
  TransactionHistory,
  TransactionHistory
>(createAccountCacheKey)

export const orderbookCache = createCache<
  readonly [boolean, Asset, Asset],
  FixedOrderbookRecord,
  FixedOrderbookRecord
>(createAssetPairCacheKey)

// Storing the array [isPresent, stellarTomlData] is important for distinguishing between
// "the data has not yet been fetched" and "we fetched, but the site doesn't provide any data"
export const stellarTomlCache = createCache<string, [boolean, any], any>(domain => domain)

export const transferInfosCache = createCache<string, [TransferServerInfo] | [], TransferServerInfo>(domain => domain)
export const tickerAssetsCache = createCache<boolean, AssetRecord[], AssetRecord[]>(testnet =>
  testnet ? "testnet" : "pubnet"
)
export const wellKnownAccountsCache = createCache<boolean, AccountRecord[], AccountRecord[]>(testnet =>
  testnet ? "testnet" : "pubnet"
)

export function resetNetworkCaches() {
  accountDataCache.clear()
  accountOpenOrdersCache.clear()
  accountTransactionsCache.clear()
  orderbookCache.clear()
}
