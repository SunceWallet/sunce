import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest"
import {
  configureHorizon,
  fetchAccountData,
  fetchLatestAccountEffect,
  refreshAccount,
  resetAllSubscriptions,
  subscribeToAccount,
  subscribeToAccountChecks,
  subscribeToAccountEffects,
  subscribeToAccountTransactions,
  subscribeToOpenOrders
} from "./stellar-network"

const respondWith = (body: unknown, status: number = 200) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }))
  )

beforeAll(() => configureHorizon({ mainnet: [], testnet: ["https://horizon-testnet.stellar.org"] }))
afterEach(() => vi.unstubAllGlobals())

test("fetchLatestAccountEffect returns the first record of the page", async () => {
  respondWith({ _embedded: { records: [{ paging_token: "200-1" }] } })
  expect(await fetchLatestAccountEffect(true, "GABC")).toEqual({ paging_token: "200-1" })
})

test("fetchLatestAccountEffect returns null for an empty page", async () => {
  respondWith({ _embedded: { records: [] } })
  expect(await fetchLatestAccountEffect(true, "GABC")).toBe(null)
})

test("fetchLatestAccountEffect returns null for an unknown account", async () => {
  respondWith({ status: 404 }, 404)
  expect(await fetchLatestAccountEffect(true, "GABC")).toBe(null)
})

test("an account with a malformed ID is an unknown one, other rejected requests fail", async () => {
  respondWith({ status: 400, extras: { invalid_field: "account_id" } }, 400)
  expect(await fetchAccountData(true, "GABC")).toBe(null)
  expect(await fetchLatestAccountEffect(true, "GABC")).toBe(null)

  respondWith({ status: 400, extras: { invalid_field: "cursor" } }, 400)
  await expect(fetchLatestAccountEffect(true, "GABC")).rejects.toThrow()
})

describe("live updates", () => {
  const MINUTE = 60_000
  // Later in every test, as the Horizon client is shared and remembers when it sent the last requests
  let startedAt = Date.now()
  let ledger: number
  let sequence: number
  let requests: string[]
  const token = () => String(BigInt(ledger) * BigInt(2 ** 32))

  const answers: Record<string, () => unknown> = {
    // How far back the server's history goes
    "": () => ({ history_elder_ledger: 1, history_latest_ledger: ledger, history_latest_ledger_closed_at: "2026-01-01" }),
    account: () => ({ account_id: "GABC", balances: [], sequence: String(sequence) }),
    assets: () => ({ _embedded: { records: [] } }),
    effects: () => ({ _embedded: { records: [{ created_at: "", paging_token: `${token()}-1`, type: "trade" }] } }),
    offers: () => ({ _embedded: { records: [{ id: "1", last_modified_ledger: ledger }] } }),
    transactions: () => ({ _embedded: { records: [{ hash: String(ledger), paging_token: token() }] } })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime((startedAt += 24 * 60 * MINUTE))
    vi.stubGlobal("self", new EventTarget())
    ledger = 1
    sequence = 1
    requests = []
    vi.stubGlobal("fetch", async (url: string) => {
      const [, last = ""] = String(url).match(/([^/?]+)(\?|$)/) || []
      const resource = last === "GABC" ? "account" : last
      if (resource) requests.push(resource)
      return new Response(JSON.stringify(answers[resource]()), {
        // Horizon does not send it along with history
        headers: {
          "Content-Type": "application/json",
          ...(["account", "offers"].includes(resource) ? { "Latest-Ledger": String(ledger) } : {})
        }
      })
    })
  })

  afterEach(() => {
    resetAllSubscriptions()
    vi.useRealTimers()
  })

  const count = () => requests.splice(0).reduce((sum: any, name) => ({ ...sum, [name]: (sum[name] || 0) + 1 }), {})

  test("a new effect refreshes account, transactions and orders once each, and nothing else does", async () => {
    const seen: Record<string, unknown[]> = { account: [], effects: [], offers: [], transactions: [] }
    subscribeToAccount(true, "GABC").subscribe(value => seen.account.push(value.account))
    subscribeToAccountEffects(true, "GABC").subscribe(value => seen.effects.push(value))
    subscribeToAccountTransactions(true, "GABC").subscribe(value => seen.transactions.push(value))
    subscribeToOpenOrders(true, "GABC").subscribe(value => seen.offers.push(value))
    await vi.advanceTimersByTimeAsync(MINUTE)
    count()

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(count()).toEqual({ effects: 5 })
    Object.values(seen).forEach(values => expect(values).toHaveLength(1))

    ledger = 2
    sequence = 2
    await vi.advanceTimersByTimeAsync(MINUTE)
    // The second one asks for those since the last check, and the third one for the history
    expect(count()).toEqual({ account: 1, assets: 1, effects: 3, offers: 1, transactions: 1 })
    Object.values(seen).forEach(values => expect(values).toHaveLength(2))
  })

  test("no transaction is missed if the account was already watched before", async () => {
    const urls: URLSearchParams[] = []
    const answer = answers.transactions
    const { fetch } = globalThis
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/transactions")) urls.push(new URL(url).searchParams)
      return fetch(url)
    })
    // Other tests have loaded the history of the usual one
    const account = "GDEF"
    subscribeToAccountEffects(true, account).subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(MINUTE)

    const seen: string[] = []
    subscribeToAccountTransactions(true, account).subscribe(({ newest }) => seen.push(newest))
    await vi.advanceTimersByTimeAsync(MINUTE)
    const cursor = token()

    ledger = 3
    answers.transactions = () => ({
      _embedded: { records: [2, 3].map(id => ({ hash: String(id), paging_token: String(id * 2 ** 32) })) }
    })
    await vi.advanceTimersByTimeAsync(MINUTE)
    answers.transactions = answer
    expect(seen).toEqual([1, 3].map(id => String(id * 2 ** 32)))
    expect(urls.map(query => query.get("cursor"))).toEqual([null, cursor])
  })

  test("refreshing on request finds a transaction without effects", async () => {
    const { effects } = answers
    const latest = effects()
    answers.effects = () => latest
    const account = "GHIJ"
    const seen: string[] = []
    subscribeToAccountTransactions(true, account).subscribe(({ newest }) => seen.push(newest))
    await vi.advanceTimersByTimeAsync(MINUTE)

    ledger = 2
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(seen).toHaveLength(1)
    refreshAccount(true, account)
    await vi.advanceTimersByTimeAsync(1000)
    answers.effects = effects
    expect(seen).toEqual([1, 2].map(id => String(id * 2 ** 32)))
  })

  test("a missing account is reported once at first, but not if a server is just behind later", async () => {
    const { fetch } = globalThis
    let isMissing = true
    vi.stubGlobal("fetch", async (url: string) =>
      isMissing && url.includes("/accounts/")
        ? new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } })
        : fetch(url)
    )
    const accounts: unknown[] = []
    const offers: unknown[] = []
    subscribeToAccount(true, "GABC").subscribe(value => accounts.push(value.account))
    subscribeToOpenOrders(true, "GABC").subscribe(value => offers.push(value))
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect([accounts, offers]).toEqual([[null], [[]]])

    isMissing = false
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(accounts[1]).toMatchObject({ account_id: "GABC" })
    isMissing = true
    ledger = 2
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    expect(accounts).toHaveLength(2)
    expect(offers).toHaveLength(2)
  })

  test("a reset ends the retries of a failed refresh", async () => {
    const { offers } = answers
    answers.offers = () => {
      throw Error("No server")
    }
    subscribeToOpenOrders(true, "GABC").subscribe(() => undefined)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(count().offers).toBeGreaterThan(1)
    resetAllSubscriptions()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    answers.offers = offers
    expect(count()).toEqual({})
  })

  test("issued assets are fetched once an hour, and after a transaction of the account", async () => {
    await Promise.all([fetchAccountData(true, "GABC"), fetchAccountData(true, "GABC")])
    await vi.advanceTimersByTimeAsync(59 * MINUTE)
    await fetchAccountData(true, "GABC")
    expect(count()).toEqual({ account: 3, assets: 1 })

    await vi.advanceTimersByTimeAsync(MINUTE)
    await fetchAccountData(true, "GABC")
    expect(count()).toEqual({ account: 1, assets: 1 })

    sequence = 2
    await fetchAccountData(true, "GABC")
    // From a server that is behind
    sequence = 1
    await fetchAccountData(true, "GABC")
    expect(count()).toEqual({ account: 2, assets: 1 })
  })

  test("a failed request for issued assets is not remembered", async () => {
    const { assets } = answers
    answers.assets = () => ({})
    await expect(fetchAccountData(true, "GABC")).rejects.toThrow()
    answers.assets = assets
    await expect(fetchAccountData(true, "GABC")).resolves.toMatchObject({ balances: [] })
  })

  test("a fetched account counts as a check", async () => {
    const checks: unknown[] = []
    const subscription = subscribeToAccountChecks().subscribe(check => checks.push(check))
    await fetchAccountData(true, "GABC")
    expect(checks).toEqual([{ accountID: "GABC", checkedAt: Date.now(), testnet: true }])
    subscription.unsubscribe()
  })
})
