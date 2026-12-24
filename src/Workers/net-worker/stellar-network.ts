import DebugLogger from "debug"
import { filter, flatMap, multicast, Observable } from "observable-fns"
import qs from "qs"
import { Asset, Horizon } from "@stellar/stellar-sdk"
import pkg from "../../../package.json"
import { CustomError } from "~Generic/lib/errors"
import { horizonProbeAccountID, resolveHorizonEndpointURL } from "~Generic/lib/horizon-servers"
import { parseAssetID } from "~Generic/lib/stellar"
import { createAccountChecks } from "../lib/account-checks"
import { createReconnectingSSE } from "../lib/event-source"
import { horizonClient, HorizonReply, HorizonServers } from "../lib/horizon-client"
import { parseJSONResponse } from "../lib/rest"
import { createRefresher, resetSubscriptions, subscribeToUpdatesAndPoll } from "../lib/subscription"
import { raiseConnectionError, ServiceID } from "./errors"
import {
  accountDataUpdates,
  offerUpdates,
  optimisticallyUpdateAccountData,
  removeStaleOptimisticUpdates
} from "./optimistic-updates/index"
import { saveWalletSnapshot } from "./snapshots"
import { AssetRecord } from "stellar-sdk/lib/types/assets"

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

const accountSubscriptionCache = new Map<string, Observable<{ account: Horizon.AccountResponse | null }>>()
const effectsSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.EffectRecord>>()
const orderbookSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.OrderbookRecord>>()
const ordersSubscriptionCache = new Map<string, Observable<Horizon.ServerApi.OfferRecord[]>>()
const transactionsSubscriptionCache = new Map<string, Observable<Horizon.HorizonApi.TransactionResponse>>()

const ISSUED_ASSETS_LIFETIME = 60 * 60_000
const issuedAssetsCache = new Map<string, { assets: Promise<AssetRecord[]>; expiresAt: number; sequence: string }>()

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
  return subscribeToLiveData<Horizon.AccountResponse | null>(testnet, accountID, {
    fetch: () => requestAccountData(testnet, accountID),
    getRevision: account => JSON.stringify(account && [account.sequence, account.balances]),
    missing: null,
    // Creating or cancelling an order changes the liabilities, but has no effects
    ownUpdates: [accountDataUpdates.observe(), offerUpdates.observe()]
  }).map(account => ({ account }))
}

export const subscribeToAccount = cachify(accountSubscriptionCache, subscribeToAccountUncached, createAccountCacheKey)

function subscribeToAccountTransactionsUncached(testnet: boolean, accountID: string) {
  const debug = DebugLogger(`net-worker:subscriptions:account-transactions:${accountID}`)
  const limit = 50

  return multicast(
    new Observable<Horizon.HorizonApi.TransactionResponse>(observer => {
      let latestCursor: string | undefined
      let isFirst = true

      const refresher = createRefresher(async () => {
        let changed = false

        for (;;) {
          // Everything older is in the history that the UI has loaded itself
          const options: FetchTransactionsOptions = latestCursor
            ? { cursor: latestCursor, limit }
            : { limit: isFirst ? 1 : 10, order: "desc" }
          const { ledger, page } = await requestAccountTransactions(testnet, accountID, { ...options, emptyOn404: true })
          const { records } = page._embedded
          const transactions = options.order === "desc" ? records.slice().reverse() : records

          isFirst = false
          transactions.forEach(transaction => {
            debug(`Received new transaction:`, transaction)
            latestCursor = transaction.paging_token
            changed = true
            observer.next(transaction)
          })
          if (options.order === "desc" || records.length < limit) {
            return { changed, ledger }
          }
        }
      })
      const events = accountChecks.watch(testnet, accountID).subscribe({
        next: event => {
          if (event.type === "effects") {
            refresher.request({ ledger: event.ledger })
          } else if (isFirst) {
            // To know where new ones start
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

export interface PaginationOptions {
  cursor?: string
  limit?: number
  order?: "asc" | "desc"
}

type AccountDataResponse = Horizon.AccountResponse & { home_domain?: string | undefined }

async function requestAccount(testnet: boolean, accountID: string, priority: number = 2) {
  const { ledger, response } = await horizonClient.request(
    testnet,
    `accounts/${accountID}?${qs.stringify(identification)}`,
    { priority }
  )

  return response.status === 404
    ? { data: undefined }
    : { data: await parseJSONResponse<AccountDataResponse>(response), ledger }
}

/** At most once an hour, and after each transaction of the account, as only those have a new sequence number */
function getIssuedAssets(testnet: boolean, accountID: string, sequence: string): Promise<AssetRecord[]> {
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
      asset_type: a.asset_type as any, // TODO: possible to resolve?
      asset_code: a.asset_code,
      asset_issuer: a.asset_issuer,
      buying_liabilities: "0",
      selling_liabilities: "0",
      last_modified_ledger: "",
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
): Promise<CollectionPage<AssetRecord>> {
  const { response } = await horizonClient.request(testnet, `assets?${qs.stringify({ asset_issuer: accountID })}`, {
    priority: 2
  })

  if (response.status === 404) {
    return createEmptyPage(response.url)
  }

  return parseJSONResponse<CollectionPage<AssetRecord>>(response)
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

  if (response.status === 404) {
    return null
  }

  const page = await parseJSONResponse<CollectionPage<Horizon.ServerApi.EffectRecord>>(response)
  return page._embedded.records
}

export async function fetchLatestAccountEffect(testnet: boolean, accountID: string) {
  return (await fetchEffects(testnet, accountID))?.[0] || null
}

export async function fetchTransactionEffects(testnet: boolean, transactionHash: string) {
  const { response } = await horizonClient.request(
    testnet,
    `transactions/${transactionHash}/effects?${qs.stringify({
      ...identification,
      limit: 200,
      order: "asc"
    })}`,
    { priority: 1 }
  )

  if (response.status === 404) {
    return []
  }

  const page = await parseJSONResponse<CollectionPage<Horizon.ServerApi.EffectRecord>>(response)
  return page._embedded.records
}

export interface FetchTransactionsOptions extends PaginationOptions {
  emptyOn404?: boolean
}

export interface TransactionsPage extends CollectionPage<Horizon.HorizonApi.TransactionResponse> {
  /** Only for descending order. A short page is no proof, as the server may just have less history than others */
  endOfHistory: boolean
}

async function requestAccountTransactions(
  testnet: boolean,
  accountID: string,
  options: FetchTransactionsOptions
): Promise<{ ledger?: number; page: TransactionsPage }> {
  const { cursor, limit = 10, order } = options
  const path = `accounts/${accountID}/transactions?${qs.stringify({ ...identification, cursor, limit, order })}`
  let reply: HorizonReply

  try {
    reply = await horizonClient.request(testnet, path, { cursor, priority: 1 })
  } catch (error) {
    if (order === "desc" && error instanceof Error && error.name === "HistoryUnavailableError") {
      // By now, every server has removed what is older than the cursor
      return { page: { ...createEmptyPage(path), endOfHistory: true } }
    }
    throw error
  }

  const { ledger, response, server } = reply

  if (response.status === 404 && options.emptyOn404) {
    return { page: { ...createEmptyPage(response.url), endOfHistory: true } }
  }

  const collection = await parseJSONResponse<CollectionPage<Horizon.HorizonApi.TransactionResponse>>(response)
  const { records } = collection._embedded

  removeStaleOptimisticUpdates(
    testnet,
    records.map(record => record.hash)
  )
  const endOfHistory =
    order === "desc" && records.length < limit && (await horizonClient.isEndOfHistory(testnet, server))
  return { ledger, page: { ...collection, endOfHistory } }
}

export async function fetchAccountTransactions(
  testnet: boolean,
  accountID: string,
  options: FetchTransactionsOptions = {}
): Promise<TransactionsPage> {
  return (await requestAccountTransactions(testnet, accountID, options)).page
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

    if (response.status === 404) {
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
