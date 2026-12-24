import DebugLogger from "debug"
import { filter, flatMap, multicast, Observable } from "observable-fns"
import qs from "qs"
import { Asset, Horizon } from "@stellar/stellar-sdk"
import pkg from "../../../package.json"
import { AccountDataResponse } from "~Generic/lib/account"
import * as cacheDatabase from "~Generic/lib/cache-db"
import type { StoredTransaction } from "~Generic/lib/cache-db"
import { CustomError } from "~Generic/lib/errors"
import { decodeTransaction, hasPathPayment } from "~Generic/lib/history-transaction"
import { horizonProbeAccountID, resolveHorizonEndpointURL } from "~Generic/lib/horizon-servers"
import { applyTimeout } from "~Generic/lib/promise"
import { parseAssetID } from "~Generic/lib/stellar"
import { createAccountChecks } from "../lib/account-checks"
import { createReconnectingSSE } from "../lib/event-source"
import { horizonClient, HorizonServers } from "../lib/horizon-client"
import { createMemoryHistoryStore } from "../lib/memory-history-store"
import { parseJSONResponse } from "../lib/rest"
import { createRefresher, resetSubscriptions, subscribeToUpdatesAndPoll } from "../lib/subscription"
import { raiseConnectionError, ServiceID } from "./errors"
import { createSavedHistoryStore } from "./history-store"
import { createHistorySync, HistoryPage, HistoryStore } from "./history-sync"
import {
  accountDataUpdates,
  offerUpdates,
  optimisticallyUpdateAccountData,
  removeStaleOptimisticUpdates
} from "./optimistic-updates/index"
import { isWalletAccount, saveWalletSnapshot } from "./snapshots"

export { setWalletAccounts } from "./snapshots"

export interface CollectionPage<T> {
  _embedded: {
    records: T[]
  }
  _links: {
    self: {
      href: string
    }
    next: {
      href: string
    }
    prev: {
      href: string
    }
  }
}

interface FeeStatsDetails {
  max: string
  min: string
  mode: string
  p10: string
  p20: string
  p30: string
  p40: string
  p50: string
  p60: string
  p70: string
  p80: string
  p90: string
  p95: string
  p99: string
}

// See <https://www.stellar.org/developers/horizon/reference/endpoints/fee-stats.html>
interface FeeStats {
  last_ledger: string
  last_ledger_base_fee: string
  ledger_capacity_usage: string
  fee_charged: FeeStatsDetails
  max_fee: FeeStatsDetails
}

export interface HorizonServerProbe {
  message?: string
  ok: boolean
  status?: number
}

const accountSubscriptionCache = new Map<string, Observable<{ account: AccountDataResponse | null }>>()
const effectsSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.EffectRecord>>()
const orderbookSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.OrderbookRecord>>()
const ordersSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.OfferRecord[]>>()
const transactionsSubscriptionCache = new Map<string, Observable<{ newest: string }>>()

const ISSUED_ASSETS_LIFETIME = 60 * 60_000
const issuedAssetsCache = new Map<string, { assets: Promise<Horizon.ServerApi.AssetRecord[]>; expiresAt: number; sequence: string }>()

const identification = {
  "X-Client-Name": "Sunce",
  "X-Client-Version": pkg.version
}

const createAccountCacheKey = (testnet: boolean, accountID: string) => `${testnet}:${accountID}`
const createOrderbookCacheKey = (testnet: boolean, sellingAsset: string, buyingAsset: string) =>
  `${testnet}:${sellingAsset}:${buyingAsset}`

const debugSubscriptionReset = DebugLogger("net-worker:reset-subscriptions")

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function getServiceID(testnet: boolean): ServiceID {
  return testnet ? ServiceID.HorizonTestnet : ServiceID.HorizonPublic
}

function cachify<T, Args extends any[]>(
  cache: Map<string, Observable<T>>,
  subscribe: (...args: Args) => Observable<T>,
  createCacheKey: (...args: Args) => string
): (...args: Args) => Observable<T> {
  return (...args: Args) => {
    const cacheKey = createCacheKey(...args)
    const cached = cache.get(cacheKey)

    if (cached) {
      return cached
    } else {
      const observable = subscribe(...args)
      cache.set(cacheKey, observable)
      return observable
    }
  }
}

/** Requests wait until this was called once */
export function configureHorizon(servers: HorizonServers) {
  horizonClient.configure(servers)

  // Needed to know if a short page is the end of history, and too late to ask once a server fails
  servers.mainnet.forEach(server => horizonClient.getServerInfo(server).catch(() => undefined))
}

export function resetAllSubscriptions() {
  debugSubscriptionReset(`Resetting all active subscriptions…`)

  accountSubscriptionCache.clear()
  effectsSubscriptionCache.clear()
  orderbookSubscriptionCache.clear()
  ordersSubscriptionCache.clear()
  transactionsSubscriptionCache.clear()
  issuedAssetsCache.clear()
  accountChecks.reset()
  resetSubscriptions()
}

const accountChecks = createAccountChecks({
  accountExists: async (testnet, accountID) => Boolean((await requestAccount(testnet, accountID)).data),
  fetchEffects,
  onConnectionError: (testnet, error) => void raiseConnectionError(error, getServiceID(testnet)),
  openStream(testnet, accountID, { getCursor, onEffect, onError }) {
    const createURL = (horizonURL: string) => {
      const query = { ...identification, cursor: getCursor() || "now" }
      return String(resolveHorizonEndpointURL(horizonURL, `accounts/${accountID}/effects?${qs.stringify(query)}`))
    }
    return createReconnectingSSE(
      { testnet, createURL, getCursor },
      { onMessage: message => onEffect(JSON.parse(message.data)), onUnexpectedError: onError }
    )
  }
})

/** Which account has a stream. null: none */
export function setVisibleAccount(testnet: boolean, accountID: string | null): void {
  accountChecks.setVisible(testnet, accountID)
}

/** Without waiting for the next check */
export function refreshAccount(testnet: boolean, accountID: string): void {
  accountChecks.refresh(testnet, accountID)
}

/** After each successful check, changed or not, and after each successful account fetch */
export const subscribeToAccountChecks = () => accountChecks.checks()

function subscribeToAccountEffectsUncached(testnet: boolean, accountID: string) {
  return multicast(
    accountChecks.watch(testnet, accountID).pipe(
      flatMap(async function*(event): AsyncIterableIterator<Horizon.ServerApi.EffectRecord> {
        if (event.type === "effects") {
          yield* event.effects
        }
      })
    )
  )
}

export const subscribeToAccountEffects = cachify(
  effectsSubscriptionCache,
  subscribeToAccountEffectsUncached,
  createAccountCacheKey
)

interface LiveDataSource<T> {
  /** `undefined` if the account does not exist */
  fetch(): Promise<{ data: T | undefined; ledger?: number }>
  /** Equal for data without a difference that matters */
  getRevision(data: T): string
  /** For an account that does not exist */
  missing: T
  /** Own transactions whose effects do not tell everything */
  ownUpdates: Observable<{ effectsAccountID: string; testnet: boolean }>[]
}

function subscribeToLiveData<T>(testnet: boolean, accountID: string, source: LiveDataSource<T>) {
  return multicast(
    new Observable<T>(observer => {
      let revision: string | undefined

      const refresher = createRefresher(async () => {
        const { data: fetched, ledger } = await source.fetch()
        // Later on it may just be a server that is behind
        const data = fetched === undefined && revision === undefined ? source.missing : fetched
        const changed = data !== undefined && source.getRevision(data) !== revision

        if (data !== undefined && changed) {
          revision = source.getRevision(data)
          observer.next(data)
        }
        return { changed, ledger }
      })
      const events = accountChecks.watch(testnet, accountID).subscribe({
        next: event => refresher.request(event.type === "effects" ? { ledger: event.ledger } : {}),
        complete: () => observer.complete()
      })
      const ownUpdates = source.ownUpdates.map(updates =>
        updates
          .pipe(filter(update => update.effectsAccountID === accountID && update.testnet === testnet))
          .subscribe(() => refresher.request({ untilChanged: true }))
      )

      return () => {
        events.unsubscribe()
        ownUpdates.forEach(subscription => subscription.unsubscribe())
        refresher.stop()
      }
    })
  )
}

/** Emits objects, as `threads` drops a plain `null` on the way to the UI. It means that the account does not exist */
function subscribeToAccountUncached(testnet: boolean, accountID: string) {
  return subscribeToLiveData<AccountDataResponse | null>(testnet, accountID, {
    fetch: () => requestAccountData(testnet, accountID),
    getRevision: account => JSON.stringify(account && [account.sequence, account.balances]),
    missing: null,
    // Creating or cancelling an order changes the liabilities, but has no effects
    ownUpdates: [accountDataUpdates.observe(), offerUpdates.observe()]
  }).map(account => ({ account }))
}

export const subscribeToAccount = cachify(accountSubscriptionCache, subscribeToAccountUncached, createAccountCacheKey)

/** Emits after new transactions were stored. To be read with `fetchNewerHistory` */
function subscribeToAccountTransactionsUncached(testnet: boolean, accountID: string) {
  const { store, syncNewer } = getHistory(testnet)

  return multicast(
    new Observable<{ newest: string }>(observer => {
      let announced: string | undefined
      let isFirst = true

      const refresher = createRefresher(async () => {
        await syncNewer(accountID)
        isFirst = false
        // Not what `syncNewer` returns, as an attempt that failed may have stored a part before
        const { newest } = await store.readHistoryRange(accountID)
        const changed = newest !== undefined && newest !== announced

        if (newest !== undefined && changed) {
          announced = newest
          observer.next({ newest })
        }
        return { changed, ledger: historyLedgers.get(createAccountCacheKey(testnet, accountID)) }
      })
      const events = accountChecks.watch(testnet, accountID).subscribe({
        next: event => {
          if (event.type === "effects") {
            // Effects do not say which transaction they belong to, but the ledger shows if a server is behind
            refresher.request({ ledger: event.ledger })
          } else if (isFirst) {
            refresher.request()
          }
        },
        complete: () => observer.complete()
      })

      return () => {
        events.unsubscribe()
        refresher.stop()
      }
    })
  )
}

export const subscribeToAccountTransactions = cachify(
  transactionsSubscriptionCache,
  subscribeToAccountTransactionsUncached,
  createAccountCacheKey
)

function subscribeToOpenOrdersUncached(testnet: boolean, accountID: string) {
  return subscribeToLiveData<Horizon.ServerApi.OfferRecord[]>(testnet, accountID, {
    fetch: () => requestOpenOrders(testnet, accountID),
    // An updated or partially filled offer keeps its ID and paging token, only `last_modified_ledger` changes
    getRevision: offers => offers.map(offer => `${offer.id}:${offer.last_modified_ledger}`).join(),
    missing: [],
    // Creating or cancelling an order has no effects
    ownUpdates: [offerUpdates.observe()]
  })
}

export const subscribeToOpenOrders = cachify(
  ordersSubscriptionCache,
  subscribeToOpenOrdersUncached,
  createAccountCacheKey
)

function assetQuery(prefix: "buying" | "selling" | "source" | "destination", asset: Asset) {
  const assetType = `${prefix}_asset_type`

  return asset.isNative()
    ? { [assetType]: "native" }
    : {
        [`${prefix}_asset_code`]: asset.getCode(),
        [`${prefix}_asset_issuer`]: asset.getIssuer(),
        [assetType]: asset.getAssetType()
      }
}

function createOrderbookQuery(selling: Asset, buying: Asset) {
  return {
    ...assetQuery("buying", buying),
    ...assetQuery("selling", selling),
    limit: 100
  }
}

function stringifyHorizonPathAsset(asset: Asset) {
  return asset.isNative() ? "native" : `${asset.getCode()}:${asset.getIssuer()}`
}

export interface PathRecord {
  destination_amount?: string
  path?: {
    asset_code?: string
    asset_issuer?: string
    asset_type: string
  }[]
  source_amount?: string
}

async function fetchPathRecords(testnet: boolean, endpoint: "paths/strict-send" | "paths/strict-receive", query: any) {
  const { response } = await horizonClient.request(testnet, `${endpoint}?${qs.stringify(query)}`, { priority: 1 })
  const page = await parseJSONResponse<CollectionPage<PathRecord>>(response)
  return page._embedded.records
}

function createEmptyOrderbookRecord(base: Asset, counter: Asset): Horizon.ServerApi.OrderbookRecord {
  return {
    _links: {
      self: {
        href: ""
      }
    },
    asks: [],
    bids: [],
    base,
    counter
  }
}

function subscribeToOrderbookUncached(testnet: boolean, sellingAsset: string, buyingAsset: string) {
  const debug = DebugLogger(`net-worker:subscriptions:orderbook:${buyingAsset}-${sellingAsset}`)

  const buying = parseAssetID(buyingAsset)
  const selling = parseAssetID(sellingAsset)
  const query = createOrderbookQuery(selling, buying)

  if (selling.equals(buying)) {
    return Observable.from<Horizon.ServerApi.OrderbookRecord>([createEmptyOrderbookRecord(buying, buying)])
  }

  const createURL = (horizonURL: string) =>
    String(resolveHorizonEndpointURL(horizonURL, `order_book?${qs.stringify({ ...query, cursor: "now" })}`))
  const fetchUpdate = () => fetchOrderbookRecord(testnet, sellingAsset, buyingAsset)

  let latestKnownSnapshot = ""
  const serviceID = getServiceID(testnet)

  // TODO: Optimize - Make UpdateT = ValueT & { [$snapshot]: string }

  return subscribeToUpdatesAndPoll(
    {
      async applyUpdate(update) {
        debug(`Received order book update:`, update)
        latestKnownSnapshot = JSON.stringify(update)
        return update
      },
      fetchUpdate,
      async init() {
        debug(`Subscribing to order book…`)
        const record = await fetchUpdate()
        latestKnownSnapshot = JSON.stringify(record)
        return record
      },
      shouldApplyUpdate(update) {
        const snapshot = JSON.stringify(update)
        return snapshot !== latestKnownSnapshot
      },
      subscribeToUpdates() {
        return new Observable<Horizon.ServerApi.OrderbookRecord>(observer =>
          createReconnectingSSE(
            { testnet, createURL },
            {
              onMessage(message) {
                const record: Horizon.ServerApi.OrderbookRecord = JSON.parse(message.data)
                observer.next(record)
              },
              onUnexpectedError(error) {
                debug(`Unexpected error:`, error)
                observer.error(error)
              }
            }
          )
        )
      }
    },
    serviceID
  )
}

export const subscribeToOrderbook = cachify(
  orderbookSubscriptionCache,
  subscribeToOrderbookUncached,
  createOrderbookCacheKey
)

/** The server does not know it, or its ID is mistyped. Accounts could be added with such an ID before it was checked */
async function isUnknownAccount(response: Response) {
  if (response.status !== 400) return response.status === 404
  const problem = await response
    .clone()
    .json()
    .catch(() => null)
  return problem?.extras?.invalid_field === "account_id"
}

async function requestAccount(testnet: boolean, accountID: string, priority: number = 2) {
  const { ledger, response } = await horizonClient.request(
    testnet,
    `accounts/${accountID}?${qs.stringify(identification)}`,
    { priority }
  )

  return (await isUnknownAccount(response))
    ? { data: undefined }
    : { data: await parseJSONResponse<AccountDataResponse>(response), ledger }
}

/** At most once an hour, and after each transaction of the account, as only those have a new sequence number */
function getIssuedAssets(testnet: boolean, accountID: string, sequence: string): Promise<Horizon.ServerApi.AssetRecord[]> {
  const cacheKey = createAccountCacheKey(testnet, accountID)
  const cached = issuedAssetsCache.get(cacheKey)

  // Older if it comes from a server that is behind
  if (cached && Date.now() < cached.expiresAt && BigInt(sequence) <= BigInt(cached.sequence)) {
    return cached.assets
  }

  const assets = fetchIssuedAssetsData(testnet, accountID).then(page => page._embedded.records)
  const entry = { assets, expiresAt: Date.now() + ISSUED_ASSETS_LIFETIME, sequence }
  issuedAssetsCache.set(cacheKey, entry)
  assets.catch(() => issuedAssetsCache.get(cacheKey) === entry && issuedAssetsCache.delete(cacheKey))
  return assets
}

async function requestAccountData(
  testnet: boolean,
  accountID: string,
  priority: number = 2,
  skipIssuedAssets = false
): Promise<{ data: AccountDataResponse | undefined; ledger?: number }> {
  const { data: accountData, ledger } = await requestAccount(testnet, accountID, priority)

  if (accountData && !skipIssuedAssets) {
    const issuedAssets = (await getIssuedAssets(testnet, accountID, accountData.sequence)).map(a => ({
      balance: "0",
      limit: "0",
      asset_type: a.asset_type,
      asset_code: a.asset_code,
      asset_issuer: a.asset_issuer,
      buying_liabilities: "0",
      selling_liabilities: "0",
      last_modified_ledger: 0,
      is_authorized: true,
      is_authorized_to_maintain_liabilities: true,
      is_clawback_enabled: a.flags.auth_clawback_enabled
    }))
    // FIXME: Add support for liquidity pools
    // Remove liquidity pools from account data
    // Add self-issued assets
    accountData.balances = [
      ...accountData.balances.filter(b => b.asset_type !== "liquidity_pool_shares"),
      ...issuedAssets
    ]
    saveWalletSnapshot("account", testnet, accountID, accountData, ledger)
  }

  accountChecks.reportCheck(testnet, accountID)
  return { data: accountData && optimisticallyUpdateAccountData(testnet, accountData), ledger }
}

export async function fetchAccountData(
  testnet: boolean,
  accountID: string,
  priority: number = 2,
  skipIssuedAssets = false
): Promise<AccountDataResponse | null> {
  return (await requestAccountData(testnet, accountID, priority, skipIssuedAssets)).data || null
}

function createEmptyPage(url: string): CollectionPage<never> {
  return {
    _links: {
      next: { href: url },
      prev: { href: url },
      self: { href: url }
    },
    _embedded: {
      records: []
    }
  }
}

export async function fetchIssuedAssetsData(
  testnet: boolean,
  accountID: string
): Promise<CollectionPage<Horizon.ServerApi.AssetRecord>> {
  const { response } = await horizonClient.request(testnet, `assets?${qs.stringify({ asset_issuer: accountID })}`, {
    priority: 2
  })

  if (response.status === 404) {
    return createEmptyPage(response.url)
  }

  return parseJSONResponse<CollectionPage<Horizon.ServerApi.AssetRecord>>(response)
}

/** Only the latest one without a cursor, otherwise those after it, oldest first. `null` if there is no such account */
async function fetchEffects(testnet: boolean, accountID: string, cursor?: string) {
  const { response } = await horizonClient.request(
    testnet,
    `accounts/${accountID}/effects?${qs.stringify({
      ...identification,
      ...(cursor ? { cursor, limit: 200, order: "asc" } : { limit: 1, order: "desc" })
    })}`,
    { cursor, priority: 2 }
  )

  if (await isUnknownAccount(response)) {
    return null
  }

  const page = await parseJSONResponse<CollectionPage<Horizon.ServerApi.EffectRecord>>(response)
  return page._embedded.records
}

export async function fetchLatestAccountEffect(testnet: boolean, accountID: string) {
  return (await fetchEffects(testnet, accountID))?.[0] || null
}

/** Those of this account. Rejects if they are not there, which does not mean that there are none */
async function fetchOwnEffects(testnet: boolean, accountID: string, { hash, pagingToken }: StoredTransaction) {
  const { response } = await horizonClient.request(
    testnet,
    `transactions/${hash}/effects?${qs.stringify({
      ...identification,
      limit: 200,
      order: "asc"
    })}`,
    { cursor: pagingToken, priority: 1 }
  )
  const page = await parseJSONResponse<CollectionPage<Horizon.ServerApi.EffectRecord>>(response)
  return page._embedded.records.filter(effect => effect.account === accountID)
}

/** The ledger of the last server that was asked for an account's history */
const historyLedgers = new Map<string, number | undefined>()

async function fetchHistoryPage(
  testnet: boolean,
  accountID: string,
  options: { cursor?: string; limit: number; order: "asc" | "desc" }
): Promise<HistoryPage> {
  const { ledger, response, server } = await horizonClient.request(
    testnet,
    `accounts/${accountID}/transactions?${qs.stringify({ ...identification, ...options })}`,
    { cursor: options.cursor, priority: 1 }
  )
  historyLedgers.set(createAccountCacheKey(testnet, accountID), ledger)

  const records = (await isUnknownAccount(response))
    ? []
    : (await parseJSONResponse<CollectionPage<Horizon.HorizonApi.TransactionResponse>>(response))._embedded.records

  removeStaleOptimisticUpdates(
    testnet,
    records.map(record => record.hash)
  )
  return {
    // A short page is no proof, as the server may just have less history than others
    endOfHistory:
      options.order === "desc" &&
      records.length < options.limit &&
      (await horizonClient.isEndOfHistory(testnet, server)),
    transactions: records.map(record => ({
      hash: record.hash,
      pagingToken: record.paging_token,
      envelopeXdr: record.envelope_xdr,
      createdAt: record.created_at,
      sourceAccount: record.source_account,
      sourceAccountSequence: record.source_account_sequence
    }))
  }
}

function createHistory(testnet: boolean, store: HistoryStore) {
  const fetchPage = fetchHistoryPage.bind(undefined, testnet)
  return { store, ...createHistorySync({ fetchPage, store }) }
}

// Testnet is reset from time to time, and nobody could tell the old transactions from the new ones
const histories = {
  mainnet: createHistory(false, createSavedHistoryStore(cacheDatabase, isWalletAccount)),
  testnet: createHistory(true, createMemoryHistoryStore())
}
const getHistory = (testnet: boolean) => histories[testnet ? "testnet" : "mainnet"]

/** Without them, the app shows an estimate for path payments. Tries again whenever such a transaction is read */
async function addMissingEffects(testnet: boolean, accountID: string, transactions: StoredTransaction[]) {
  return Promise.all(
    transactions.map(async transaction => {
      if (transaction.effects || !hasPathPayment(decodeTransaction(transaction.envelopeXdr, testnet))) {
        return transaction
      }
      try {
        const effects = await fetchOwnEffects(testnet, accountID, transaction)
        // They can be shown, saved or not
        await getHistory(testnet)
          .store.saveTransactionEffects(accountID, transaction.pagingToken, effects)
          .catch(() => undefined)
        return { ...transaction, effects }
      } catch (error) {
        return transaction
      }
    })
  )
}

/** Newest first */
export interface TransactionsPage {
  olderTransactionsAvailable: boolean
  transactions: StoredTransaction[]
}

/** How long saved transactions wait for missing effects. They have to show without a server, too */
const SAVED_EFFECTS_TIMEOUT = 2000

async function createTransactionsPage(
  testnet: boolean,
  accountID: string,
  transactions: StoredTransaction[],
  wasSaved: boolean
): Promise<TransactionsPage> {
  const { endReached, oldest } = await getHistory(testnet).store.readHistoryRange(accountID)
  const complete = addMissingEffects(testnet, accountID, transactions)

  return {
    olderTransactionsAvailable: !endReached || transactions[transactions.length - 1]?.pagingToken !== oldest,
    transactions: await (wasSaved ? applyTimeout(complete, SAVED_EFFECTS_TIMEOUT, () => transactions) : complete)
  }
}

/** Older than `before`, or the newest ones. Asks the servers only if nothing is stored */
export async function fetchAccountHistory(
  testnet: boolean,
  accountID: string,
  { before, limit }: { before?: string; limit: number }
): Promise<TransactionsPage> {
  const { loadOlder, store } = getHistory(testnet)

  for (let wasSaved = true; ; wasSaved = false) {
    const transactions = await store.readTransactions(accountID, { before, limit })
    if (transactions.length > 0) {
      return createTransactionsPage(testnet, accountID, transactions, wasSaved)
    }

    const { added, endReached } = await loadOlder(accountID)
    if (added === 0) {
      return { olderTransactionsAvailable: !endReached, transactions: [] }
    }
  }
}

/**
 * Stored transactions that are newer than `after`. They do not continue that list if it is not part of the stored
 * history any more, or if there are more than `limit`. Then these are the newest ones, to replace it.
 */
export async function fetchNewerHistory(
  testnet: boolean,
  accountID: string,
  { after, limit }: { after?: string; limit: number }
): Promise<TransactionsPage & { continuesList: boolean }> {
  const newest = await getHistory(testnet).store.readTransactions(accountID, { limit: limit + 1 })
  const index = newest.findIndex(({ pagingToken }) => pagingToken === after)
  const transactions = newest.slice(0, index === -1 ? limit : index)

  return { ...(await createTransactionsPage(testnet, accountID, transactions, false)), continuesList: index !== -1 }
}

async function requestOpenOrders(
  testnet: boolean,
  accountID: string
): Promise<{ data: Horizon.ServerApi.OfferRecord[] | undefined; ledger?: number }> {
  const limit = 200
  const offers: Horizon.ServerApi.OfferRecord[] = []
  // The oldest one of all pages, as they can come from different servers
  let oldestLedger = Infinity

  for (;;) {
    const cursor = offers[offers.length - 1]?.paging_token
    const query = qs.stringify({ ...identification, cursor, limit, order: "desc" })
    // The client is not told about the cursor, as it is no position in the history
    const { ledger = NaN, response } = await horizonClient.request(testnet, `accounts/${accountID}/offers?${query}`, {
      priority: 1
    })

    if (await isUnknownAccount(response)) {
      return { data: undefined }
    }
    const { records } = (await parseJSONResponse<CollectionPage<Horizon.ServerApi.OfferRecord>>(response))._embedded
    offers.push(...records)
    oldestLedger = Math.min(oldestLedger, ledger)

    if (records.length < limit) {
      const knownLedger = Number.isNaN(oldestLedger) ? undefined : oldestLedger
      saveWalletSnapshot("offers", testnet, accountID, offers, knownLedger)
      return { data: offers, ledger: knownLedger }
    }
  }
}

/** All of them, newest first */
export async function fetchAccountOpenOrders(testnet: boolean, accountID: string) {
  return (await requestOpenOrders(testnet, accountID)).data || []
}

export async function fetchFeeStats(testnet: boolean): Promise<FeeStats> {
  const { response } = await horizonClient.request(testnet, "fee_stats", { priority: 10 })

  if (!response.ok) {
    throw CustomError("RequestFailedError", `Request to ${response.url} failed with status code ${response.status}`, {
      target: response.url,
      status: response.status
    })
  }
  return response.json()
}

export async function fetchOrderbookRecord(testnet: boolean, sellingAsset: string, buyingAsset: string) {
  if (buyingAsset === sellingAsset) {
    return createEmptyOrderbookRecord(parseAssetID(buyingAsset), parseAssetID(buyingAsset))
  }
  const query = createOrderbookQuery(parseAssetID(sellingAsset), parseAssetID(buyingAsset))
  const { response } = await horizonClient.request(
    testnet,
    `order_book?${qs.stringify({ ...identification, ...query })}`,
    { priority: 1 }
  )
  return parseJSONResponse<Horizon.ServerApi.OrderbookRecord>(response)
}

export async function fetchStrictSendPaths(
  testnet: boolean,
  sourceAssetID: string,
  sourceAmount: string,
  destinationAssetID: string
) {
  const sourceAsset = parseAssetID(sourceAssetID)
  const destinationAsset = parseAssetID(destinationAssetID)
  const query = {
    ...identification,
    ...assetQuery("source", sourceAsset),
    destination_assets: stringifyHorizonPathAsset(destinationAsset),
    source_amount: sourceAmount
  }
  return fetchPathRecords(testnet, "paths/strict-send", query)
}

export async function fetchStrictReceivePaths(
  testnet: boolean,
  sourceAssetID: string,
  destinationAssetID: string,
  destinationAmount: string
) {
  const sourceAsset = parseAssetID(sourceAssetID)
  const destinationAsset = parseAssetID(destinationAssetID)
  const query = {
    ...identification,
    ...assetQuery("destination", destinationAsset),
    destination_amount: destinationAmount,
    source_assets: stringifyHorizonPathAsset(sourceAsset)
  }
  return fetchPathRecords(testnet, "paths/strict-receive", query)
}

export async function fetchTimebounds(testnet: boolean, timeout: number) {
  const { response } = await horizonClient.request(testnet, `fee_stats?${qs.stringify(identification)}`, {
    priority: 10
  })

  if (!response.ok) {
    throw CustomError("RequestFailedError", `Request to ${response.url} failed with status code ${response.status}`, {
      target: response.url,
      status: response.status
    })
  }

  const dateHeader = response.headers.get("date")
  const parsedServerTime = dateHeader ? Math.floor(Date.parse(dateHeader) / 1000) : Number.NaN
  const currentTime = Number.isNaN(parsedServerTime) ? Math.floor(Date.now() / 1000) : parsedServerTime

  return {
    minTime: 0,
    maxTime: currentTime + timeout
  }
}

export async function probeHorizonServer(horizonURL: string): Promise<HorizonServerProbe> {
  const url = resolveHorizonEndpointURL(horizonURL, `accounts/${horizonProbeAccountID}?${qs.stringify(identification)}`)

  try {
    const response = await Promise.race([
      fetch(String(url)),
      delay(10_000).then(() => {
        throw Error("Timed out while waiting for Horizon.")
      })
    ])

    if (!response.ok) {
      let message = `Request failed with status ${response.status}.`

      try {
        const text = await response.text()
        if (text) {
          message = text
        }
      } catch (error) {
        // ignore parsing failures while probing
      }

      return {
        message,
        ok: false,
        status: response.status
      }
    }

    await parseJSONResponse(response)

    return {
      ok: true,
      status: response.status
    }
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      ok: false
    }
  }
}
