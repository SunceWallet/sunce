import http2 from "node:http2"
import BigNumber from "big.js"
import { Networks, StrKey } from "@stellar/stellar-sdk"
import { FakeServer, readBody, Request, Response, sendJSON, startEventStream } from "./fake-server"
import {
  AccountState,
  assetFields,
  ClosedLedger,
  fromStroops,
  HistoryRecord,
  Ledger,
  liabilities,
  NewTransaction,
  Offer,
  subentryCount
} from "./ledger"

export type ServerName = "sdf" | "stellarx" | "lobstr"
type SimpleMode =
  | "up"
  | "down" // connection refused
  | "hang" // accepts, never answers
  | "lose-replies" // handles the request, then drops the connection
  | { status: number }
export type ServerMode = SimpleMode | { posts: SimpleMode } // only for submissions, and "up" for the rest

export interface FakeHorizon {
  setMode(server: ServerName | "all", mode: ServerMode): void
  setElderLedger(server: ServerName, ledger: number): void // answers as in the table in spec 3.2
  setLag(server: ServerName, ledgers: number): void // does not know the latest ledgers yet
  setLatency(ms: number): void
  /** Moves the ledger close time and the Date header, for example past a transaction's expiry */
  advanceTime(seconds: number): void
  addAccount(account: { id: string; balance: string; signers?: string[]; offers?: number; testnet?: boolean }): void
  /** Adds transactions with envelopes, effects and paging tokens, and updates balances */
  addPayments(accountID: string, payments: { amount: string; from?: string; pathPayment?: boolean }[]): string[] // hashes
  /** Adds any other transaction, and the trades it causes. Orders are only filled by this. Returns its hash */
  addTransaction(transaction: NewTransaction): string
  /** The ledger a transaction is in, for use with setElderLedger */
  ledgerOf(hash: string): number
  /** The paths of those that are open right now */
  openStreams(): string[]
  requests: { at: number; server: ServerName; method: string; path: string; query: URLSearchParams; stream: boolean }[]
  submitted: { hash: string; envelopeXdr: string; server: ServerName; applied: boolean }[]
}

/** SDF also runs the testnet server, so it shares the mode of "sdf" */
export const horizonHosts: Record<string, ServerName> = {
  "horizon.stellar.org": "sdf",
  "horizon-testnet.stellar.org": "sdf",
  "horizon.stellarx.com": "stellarx",
  "horizon.stellar.lobstr.co": "lobstr"
}

const serverNames: ServerName[] = ["sdf", "stellarx", "lobstr"]
const IDLE_STREAM_TIMEOUT = 10_000

interface Stream {
  server: ServerName
  path: string
  res: Response
  lastEventAt: number
  read(): { id?: string; data: any }[]
}

/** What one server knows: the ledgers from `elder` to `ledger` */
interface View {
  elder: number
  ledger: ClosedLedger
  network: Ledger
}

const cursorParts = (cursor: string) => cursor.split("-").map(part => BigInt(part))
const ledgerOfCursor = (cursor: string) => Number(cursorParts(cursor)[0] / BigInt(2 ** 32))

function compareCursors(a: string, b: string) {
  const [tokenA, indexA = BigInt(0)] = cursorParts(a)
  const [tokenB, indexB = BigInt(0)] = cursorParts(b)
  return tokenA === tokenB ? Number(indexA - indexB) : tokenA < tokenB ? -1 : 1
}

const isVisible = (view: View) => (record: HistoryRecord) =>
  record.ledger >= view.elder && record.ledger <= view.ledger.sequence

const problem = (status: number, type: string, title: string) => ({
  status,
  body: { type: `https://stellar.org/horizon-errors/${type}`, title, status, detail: title }
})
const notFound = () => problem(404, "not_found", "Resource Missing")

function priceFraction(price: string) {
  // shortcut: exact for up to 7 decimals and prices below 214, Horizon searches for the best fraction
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  const n = Number(BigNumber(price).mul(1e7).toFixed(0))
  const divisor = gcd(n, 1e7)
  return { n: n / divisor, d: 1e7 / divisor }
}

function accountRecord(account: AccountState) {
  return {
    _links: {},
    id: account.id,
    account_id: account.id,
    paging_token: account.id,
    sequence: String(account.sequence),
    subentry_count: subentryCount(account),
    home_domain: account.homeDomain,
    last_modified_ledger: account.lastModified,
    thresholds: {
      low_threshold: account.thresholds.low,
      med_threshold: account.thresholds.med,
      high_threshold: account.thresholds.high
    },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
    balances: Object.entries(account.balances)
      .sort(([a], [b]) => Number(a === "native") - Number(b === "native"))
      .map(([asset, line]) => ({
        balance: fromStroops(line.balance),
        buying_liabilities: fromStroops(liabilities(account, asset).buying),
        selling_liabilities: fromStroops(liabilities(account, asset).selling),
        ...(asset === "native"
          ? {}
          : {
              limit: fromStroops(line.limit),
              last_modified_ledger: account.lastModified,
              is_authorized: true,
              is_authorized_to_maintain_liabilities: true
            }),
        ...assetFields(asset)
      })),
    signers: account.signers.map(signer => ({ ...signer, type: "ed25519_public_key" })),
    num_sponsoring: 0,
    num_sponsored: 0,
    data: account.data
  }
}

function offerRecord(account: AccountState, offer: Offer) {
  return {
    _links: {},
    id: offer.id,
    paging_token: offer.id,
    seller: account.id,
    selling: assetFields(offer.selling),
    buying: assetFields(offer.buying),
    amount: fromStroops(offer.amount),
    price_r: priceFraction(offer.price),
    price: BigNumber(offer.price).toFixed(7),
    last_modified_ledger: offer.lastModified
  }
}

function assetFromQuery(query: URLSearchParams, prefix: string) {
  return query.get(`${prefix}asset_type`) === "native"
    ? "native"
    : `${query.get(`${prefix}asset_code`)}:${query.get(`${prefix}asset_issuer`)}`
}

function orderBook(view: View, query: URLSearchParams) {
  const base = assetFromQuery(query, "selling_")
  const counter = assetFromQuery(query, "buying_")
  const offers = Array.from(view.ledger.accounts.values()).flatMap(account => account.offers)

  const side = (selling: string, buying: string, price: (offer: Offer) => BigNumber) =>
    offers
      .filter(offer => offer.selling === selling && offer.buying === buying)
      .map(offer => ({ offer, value: price(offer).toFixed(7) }))
      .sort((a, b) => Number(a.offer.price) - Number(b.offer.price))
      .slice(0, Number(query.get("limit") || 20))
      .map(({ offer, value }) => ({ price_r: priceFraction(value), price: value, amount: fromStroops(offer.amount) }))

  return {
    asks: side(base, counter, offer => BigNumber(offer.price)),
    bids: side(counter, base, offer => BigNumber(1).div(offer.price)),
    base: assetFields(base),
    counter: assetFields(counter)
  }
}

function paths(query: URLSearchParams, strict: "send" | "receive") {
  const parse = (id: string) => (id === "native" ? id : id.split(",")[0])
  const amount = query.get(strict === "send" ? "source_amount" : "destination_amount")!
  const source = strict === "send" ? assetFromQuery(query, "source_") : parse(query.get("source_assets") || "native")
  const destination =
    strict === "send" ? parse(query.get("destination_assets") || "native") : assetFromQuery(query, "destination_")

  return [
    {
      ...assetFields(source, "source_"),
      source_amount: amount,
      ...assetFields(destination, "destination_"),
      destination_amount: amount,
      path: []
    }
  ]
}

function issuedAssets(view: View, query: URLSearchParams) {
  const holders = new Map<string, bigint[]>()
  for (const account of Array.from(view.ledger.accounts.values())) {
    for (const [asset, line] of Object.entries(account.balances)) {
      const [code, issuer] = asset.split(":")
      if (!issuer || (query.get("asset_issuer") || issuer) !== issuer) continue
      if ((query.get("asset_code") || code) !== code) continue
      holders.set(asset, [...(holders.get(asset) || []), line.balance])
    }
  }
  return Array.from(holders).map(([asset, balances]) => ({
    _links: { toml: { href: "" } },
    ...assetFields(asset),
    paging_token: asset,
    num_accounts: balances.length,
    amount: fromStroops(balances.reduce((sum, balance) => sum + balance, BigInt(0))),
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false }
  }))
}

export class FakeHorizonServers implements FakeHorizon {
  readonly requests: FakeHorizon["requests"] = []
  readonly submitted: FakeHorizon["submitted"] = []
  readonly mainnet = new Ledger(Networks.PUBLIC)
  readonly testnet = new Ledger(Networks.TESTNET)

  private readonly servers: Record<ServerName, FakeServer>
  private readonly modes: Record<ServerName, ServerMode> = { sdf: "up", stellarx: "up", lobstr: "up" }
  private readonly elderLedgers: Record<ServerName, number> = { sdf: 0, stellarx: 0, lobstr: 0 }
  private readonly lags: Record<ServerName, number> = { sdf: 0, stellarx: 0, lobstr: 0 }
  private latency = 0
  private readonly streams = new Set<Stream>()
  private timer?: NodeJS.Timeout

  constructor(pem: Buffer) {
    const create = (name: ServerName) => new FakeServer(pem, (req, res) => this.handle(name, req, res))
    this.servers = { sdf: create("sdf"), stellarx: create("stellarx"), lobstr: create("lobstr") }
  }

  async start() {
    await Promise.all(serverNames.map(name => this.servers[name].start()))
    this.timer = setInterval(() => this.updateStreams(), 250)
  }

  stop() {
    clearInterval(this.timer)
    serverNames.forEach(name => this.servers[name].stop())
  }

  portOf(host: string) {
    return this.servers[horizonHosts[host]].port
  }

  setMode(server: ServerName | "all", mode: ServerMode) {
    for (const name of server === "all" ? serverNames : [server]) {
      this.modes[name] = mode
      if (mode === "down") {
        this.servers[name].stop()
      } else if (!this.servers[name].running) {
        this.servers[name].start().catch(error => {
          throw error
        })
      }
      if (mode !== "up" && mode !== "hang" && !(typeof mode === "object" && "posts" in mode)) {
        this.streams.forEach(stream => stream.server === name && this.closeStream(stream))
      }
    }
  }

  setElderLedger(server: ServerName, ledger: number) {
    this.elderLedgers[server] = ledger
  }

  setLag(server: ServerName, ledgers: number) {
    this.lags[server] = ledgers
    this.updateStreams()
  }

  setLatency(ms: number) {
    this.latency = ms
  }

  advanceTime(seconds: number) {
    this.mainnet.advanceTime(seconds)
    this.testnet.advanceTime(seconds)
    this.updateStreams()
  }

  addAccount(account: Parameters<FakeHorizon["addAccount"]>[0]) {
    const network = account.testnet ? this.testnet : this.mainnet
    network.createAccount(account.id, account.balance, account.signers, account.offers)
  }

  addPayments(accountID: string, payments: { amount: string; from?: string; pathPayment?: boolean }[]) {
    const network = this.testnet.latest.accounts.has(accountID) ? this.testnet : this.mainnet
    const hashes = payments.map(payment => network.addPayment(accountID, payment))
    this.updateStreams()
    return hashes
  }

  addTransaction(transaction: NewTransaction) {
    const accountID = transaction.from || transaction.fills?.[0]?.owner
    const network = accountID && this.testnet.latest.accounts.has(accountID) ? this.testnet : this.mainnet
    const hash = network.addTransaction(transaction)
    this.updateStreams()
    return hash
  }

  ledgerOf(hash: string): number {
    const record = [...this.mainnet.transactions, ...this.testnet.transactions].find(tx => tx.hash === hash)
    if (!record) throw Error(`No transaction ${hash} in the fake ledger`)
    return record.ledger
  }

  openStreams() {
    return Array.from(this.streams, ({ path }) => path)
  }

  private view(server: ServerName, network: Ledger): View {
    network.closeOverdue()
    const newest = network.latest.sequence - this.lags[server]
    const known = network.closed.filter(ledger => ledger.sequence <= newest)
    return { elder: this.elderLedgers[server], ledger: known[known.length - 1] || network.closed[0], network }
  }

  private async handle(server: ServerName, req: Request, res: Response) {
    const url = new URL(req.url, `https://${req.authority || req.headers.host}`)
    const network = url.hostname === "horizon-testnet.stellar.org" ? this.testnet : this.mainnet
    const stream = String(req.headers.accept).includes("text/event-stream")
    const setting = this.modes[server]
    const onlyPosts = typeof setting === "object" && "posts" in setting
    const mode = onlyPosts && req.method !== "POST" ? "up" : onlyPosts ? setting.posts : setting
    const { pathname: path, searchParams: query } = url

    this.requests.push({ at: Date.now(), server, method: req.method, path, query, stream })
    if (mode === "hang") return

    await new Promise(resolve => setTimeout(resolve, this.latency))
    if (res.stream?.destroyed) return

    const headers: Record<string, string> = { Date: new Date(network.now()).toUTCString() }

    if (typeof mode === "object") {
      return sendJSON(res, mode.status, problem(mode.status, "simulated", "Simulated failure").body, headers)
    }

    if (stream && mode === "up" && this.openStream(server, network, path, query, res, headers)) return

    const { status, body } =
      req.method === "POST"
        ? this.submit(server, network, path, query.get("tx") || new URLSearchParams(await readBody(req)).get("tx"))
        : this.read(this.view(server, network), url)

    if (mode === "lose-replies") {
      // Chrome silently repeats a request if its whole connection is lost, but not if only this stream is
      res.stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR)
      return
    }
    // The real ones do not send it along with history
    const hasLedger = /^\/accounts\/\w+(\/offers)?$/.test(path)
    if (status < 400 && hasLedger) headers["Latest-Ledger"] = String(this.view(server, network).ledger.sequence)
    sendJSON(res, status, body, headers)
  }

  private submit(server: ServerName, network: Ledger, path: string, envelopeXdr: string | null) {
    if (path !== "/transactions" || !envelopeXdr) return notFound()

    const result = network.submit(envelopeXdr)
    const hash = network.hashOf(envelopeXdr)
    this.submitted.push({ hash, envelopeXdr, server, applied: result.applied })
    this.updateStreams()
    return result
  }

  private read(view: View, url: URL): { status: number; body: any } {
    const { searchParams: query } = url
    const [resource = "", id, sub] = url.pathname.split("/").filter(Boolean)
    const { ledger, network } = view
    const visible = isVisible(view)
    const account = resource === "accounts" ? ledger.accounts.get(id) : undefined
    if (resource === "accounts" && id && !StrKey.isValidEd25519PublicKey(id)) {
      const { status, body } = problem(400, "bad_request", "Bad Request")
      return { status, body: { ...body, extras: { invalid_field: "account_id" } } }
    }

    switch ([resource, id && ":id", sub].filter(Boolean).join("/")) {
      case "":
        return {
          status: 200,
          body: {
            horizon_version: "fake",
            history_elder_ledger: Math.max(view.elder, network.closed[0].sequence),
            history_latest_ledger: ledger.sequence,
            history_latest_ledger_closed_at: new Date(ledger.closedAt).toISOString(),
            core_latest_ledger: ledger.sequence,
            network_passphrase: network.passphrase
          }
        }
      case "accounts/:id":
        return account ? { status: 200, body: accountRecord(account) } : notFound()
      case "accounts/:id/transactions":
        if (!account) return notFound()
        return this.page(
          view,
          url,
          network.transactions.filter(
            tx => tx.participants.includes(id) && (tx.successful || query.get("include_failed") === "true")
          )
        )
      case "accounts/:id/effects":
        if (!account) return notFound()
        return this.page(view, url, network.effects.filter(effect => effect.account === id))
      case "accounts/:id/offers":
        if (!account) return notFound()
        return this.list(
          url,
          account.offers.map(offer => offerRecord(account, offer))
        )
      case "transactions/:id": {
        const record = network.transactions.filter(visible).find(tx => tx.hash === id)
        return record ? { status: 200, body: record } : notFound()
      }
      case "transactions/:id/effects":
        if (!network.transactions.filter(visible).some(tx => tx.hash === id)) return notFound()
        return this.page(view, url, network.effects.filter(effect => effect.transaction_hash === id))
      case "ledgers":
        return this.list(
          url,
          network.closed
            .filter(({ sequence }) => sequence >= view.elder && sequence <= ledger.sequence)
            .map(({ sequence, closedAt }) => ({
              id: String(sequence),
              paging_token: String(BigInt(sequence) * BigInt(2 ** 32)),
              sequence,
              closed_at: new Date(closedAt).toISOString()
            }))
        )
      case "assets":
        return this.list(url, issuedAssets(view, query))
      case "order_book":
        return { status: 200, body: orderBook(view, query) }
      case "paths/:id":
        return this.list(url, id === "strict-send" ? paths(query, "send") : paths(query, "receive"))
      case "fee_stats": {
        const fees = Object.fromEntries(
          ["max", "min", "mode", "p10", "p20", "p30", "p40", "p50", "p60", "p70", "p80", "p90", "p95", "p99"].map(
            key => [key, "100"]
          )
        )
        return {
          status: 200,
          body: {
            last_ledger: String(ledger.sequence),
            last_ledger_base_fee: "100",
            ledger_capacity_usage: "0.1",
            fee_charged: fees,
            max_fee: fees
          }
        }
      }
      default:
        throw Error(`The fake Horizon has no ${url.pathname}`)
    }
  }

  /** History, which each server has only a part of */
  private page(view: View, url: URL, records: HistoryRecord[]) {
    const cursor = url.searchParams.get("cursor")
    if (cursor && url.searchParams.get("order") === "desc" && ledgerOfCursor(cursor) < view.elder) {
      return problem(410, "before_history", "Data Requested Is Before Recorded History")
    }
    return this.list(url, records.filter(isVisible(view)))
  }

  private list(url: URL, records: Record<string, any>[]) {
    const cursor = url.searchParams.get("cursor")
    const descending = url.searchParams.get("order") === "desc"
    const limit = Number(url.searchParams.get("limit") || 10)

    const ordered = descending ? records.slice().reverse() : records
    const following = cursor
      ? ordered.filter(({ paging_token = "" }) => {
          const difference = compareCursors(paging_token, cursor)
          return descending ? difference < 0 : difference > 0
        })
      : ordered
    const page = following.slice(0, limit)

    const link = (token: string | null | undefined, order: string) => {
      const href = new URL(url.href)
      if (token) href.searchParams.set("cursor", token)
      href.searchParams.set("order", order)
      return { href: href.href }
    }
    const [order, opposite] = descending ? ["desc", "asc"] : ["asc", "desc"]
    return {
      status: 200,
      body: {
        _links: {
          self: { href: url.href },
          next: link(page[page.length - 1]?.paging_token || cursor, order),
          prev: link(page[0]?.paging_token || cursor, opposite)
        },
        _embedded: { records: page }
      }
    }
  }

  private openStream(
    server: ServerName,
    network: Ledger,
    path: string,
    query: URLSearchParams,
    res: Response,
    headers: Record<string, string>
  ) {
    let read: Stream["read"]
    const [, accountID] = path.match(/^\/accounts\/([^/]+)\/effects$/) || []

    if (accountID) {
      const visible = () => {
        const isKnown = isVisible(this.view(server, network))
        return network.effects.filter(effect => effect.account === accountID && isKnown(effect))
      }
      const requested = query.get("cursor") || "0"
      let cursor = requested === "now" ? visible().slice(-1)[0]?.paging_token || "0" : requested
      read = () => {
        const effects = visible().filter(effect => compareCursors(effect.paging_token, cursor) > 0)
        if (effects.length > 0) cursor = effects[effects.length - 1].paging_token
        return effects.map(effect => ({ id: effect.paging_token, data: effect }))
      }
    } else if (path === "/order_book") {
      let last = ""
      read = () => {
        const data = orderBook(this.view(server, network), query)
        if (JSON.stringify(data) === last) return []
        last = JSON.stringify(data)
        return [{ data }]
      }
    } else {
      return false
    }

    const stream: Stream = { server, path, res, read, lastEventAt: Date.now() }
    startEventStream(res, headers)
    this.streams.add(stream)
    res.on("close", () => this.streams.delete(stream))
    this.updateStreams()
    return true
  }

  private updateStreams() {
    this.streams.forEach(stream => {
      if (this.modes[stream.server] === "hang") return

      for (const { id, data } of stream.read()) {
        stream.lastEventAt = Date.now()
        stream.res.write(`${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(data)}\n\n`)
      }
      if (Date.now() - stream.lastEventAt > IDLE_STREAM_TIMEOUT) this.closeStream(stream)
    })
  }

  private closeStream(stream: Stream) {
    this.streams.delete(stream)
    stream.res.end('event: close\ndata: "byebye"\n\n')
  }
}
