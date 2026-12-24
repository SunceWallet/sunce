import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createHorizonClient, HorizonClient } from "./horizon-client"

const sdf = "https://horizon.stellar.org"
const stellarx = "https://horizon.stellarx.com"
const lobstr = "https://horizon.stellar.lobstr.co"
const testnetServer = "https://horizon-testnet.stellar.org"
const mainnet = [sdf, stellarx, lobstr]

type Behaviour = "up" | "down" | "hang" | number

let behaviour: Record<string, Behaviour>
let elderLedgers: Record<string, number>
let requests: { server: string; path: string; at: number }[]

const fakeFetch = vi.fn(async (input: any, init?: RequestInit) => {
  const { origin, pathname, search } = new URL(input)
  requests.push({ server: origin, path: pathname + search, at: Date.now() })
  const mode = behaviour[origin] || "up"

  if (mode === "down") throw new TypeError("Failed to fetch")
  if (mode === "hang") {
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
    })
  }
  if (mode !== "up") return new Response("{}", { status: mode })
  if (pathname === "/") {
    return Response.json({
      history_elder_ledger: elderLedgers[origin] || 1,
      history_latest_ledger: 1000,
      history_latest_ledger_closed_at: "2026-01-01T00:00:00Z"
    })
  }
  return Response.json({}, { headers: { "Latest-Ledger": "1001" } })
})

function createClient(servers = { mainnet, testnet: [testnetServer] }) {
  const client = createHorizonClient({ fetch: fakeFetch, now: () => Date.now() })
  client.configure(servers)
  return client
}

/** The servers that got a request for data, not for their root endpoint */
const askedForData = () => requests.filter(({ path }) => path !== "/").map(({ server }) => server)
const cursorIn = (ledger: number) => String(BigInt(ledger) * BigInt(2 ** 32) + BigInt(4096))

beforeEach(() => {
  vi.useFakeTimers()
  fakeFetch.mockClear()
  behaviour = {}
  elderLedgers = {}
  requests = []
})
afterEach(() => vi.useRealTimers())

describe("choosing a server", () => {
  test("uses the preferred server only, as long as it answers", async () => {
    const client = createClient()
    const reply = await client.request(false, "accounts/G?limit=1")
    await client.request(false, "accounts/G")

    expect(reply).toMatchObject({ server: sdf, ledger: 1001 })
    expect(requests[0].path).toBe("/accounts/G?limit=1")
    expect(askedForData()).toEqual([sdf, sdf])
    expect(client.latestLedger(false)).toBe(1001)
    expect(client.latestLedger(true)).toBe(undefined)
  })

  test.each<Behaviour>(["down", 429, 503])("fails over in the configured order: %s", async mode => {
    behaviour = { [sdf]: mode, [stellarx]: mode }
    expect((await createClient().request(false, "accounts/G")).server).toBe(lobstr)
    expect(askedForData()).toEqual([sdf, stellarx, lobstr])
  })

  test("fails over if no headers arrive within 5 s", async () => {
    behaviour = { [sdf]: "hang" }
    const reply = createClient().request(false, "accounts/G")

    await vi.advanceTimersByTimeAsync(4999)
    expect(askedForData()).toEqual([sdf])
    await vi.advanceTimersByTimeAsync(1)
    expect((await reply).server).toBe(stellarx)
  })

  test("does not interrupt a slow download", async () => {
    createClient().request(false, "accounts/G")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fakeFetch.mock.calls[0][1]!.signal!.aborted).toBe(false)
  })

  test.each([400, 404, 410])("returns a %i, since it is an answer", async status => {
    behaviour = { [sdf]: status }
    const { response, ledger } = await createClient().request(false, "accounts/G")
    expect(response.status).toBe(status)
    expect(ledger).toBe(undefined)
    expect(askedForData()).toEqual([sdf])
  })

  test("rejects after one pass over all servers, with the error of the preferred one", async () => {
    behaviour = { [sdf]: 503, [stellarx]: "down", [lobstr]: "down" }
    await expect(createClient().request(false, "accounts/G")).rejects.toMatchObject({
      name: "RequestFailedError",
      status: 503
    })
    expect(askedForData()).toEqual(mainnet)
  })

  test("skips an unhealthy server for 30 s, then 60 s, up to 5 min", async () => {
    const client = createClient()
    behaviour = { [sdf]: "down" }
    await client.request(false, "accounts/G")

    for (const seconds of [30, 60, 120, 240, 300, 300]) {
      requests = []
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
      await client.request(false, "accounts/G")
      expect(askedForData()).toEqual([stellarx])

      requests = []
      await vi.advanceTimersByTimeAsync(1)
      await client.request(false, "accounts/G")
      expect(askedForData()).toEqual([sdf, stellarx])
    }
  })

  test("starts again at 30 s after a success", async () => {
    const client = createClient()
    client.reportResult(sdf, false)
    await vi.advanceTimersByTimeAsync(30_000)
    client.reportResult(sdf, false)
    client.reportResult(sdf, true)
    client.reportResult(sdf, false)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(await client.pickServer(false)).toBe(stellarx)
    await vi.advanceTimersByTimeAsync(1)
    expect(await client.pickServer(false)).toBe(sdf)
  })

  test("counts failures at the same time once", async () => {
    const client = createClient()
    behaviour = { [sdf]: "down" }
    await Promise.all([1, 2, 3, 4].map(() => client.request(false, "accounts/G")))

    await vi.advanceTimersByTimeAsync(30_000)
    expect(await client.pickServer(false)).toBe(sdf)
  })

  test("tries unhealthy servers if there is no other", async () => {
    const client = createClient()
    mainnet.forEach(server => client.reportResult(server, false))
    expect((await client.request(false, "accounts/G")).server).toBe(sdf)
  })

  test("never contacts another server than a custom one", async () => {
    const custom = "https://horizon.example.com/api"
    const client = createClient({ mainnet: [custom], testnet: [testnetServer] })
    behaviour = { "https://horizon.example.com": "down" }

    await expect(client.request(false, "accounts/G")).rejects.toThrow("Failed to fetch")
    await expect(client.request(false, "accounts/G", { cursor: cursorIn(5) })).rejects.toThrow("Failed to fetch")
    await expect(client.getServerInfo(sdf)).rejects.toThrow("Not a configured Horizon server")
    expect(await client.isEndOfHistory(false, custom)).toBe(false)
    expect(new Set(requests.map(({ server }) => server))).toEqual(new Set(["https://horizon.example.com"]))
    expect(requests[0].path).toBe("/api/accounts/G")
  })

  test("does not send waiting requests to servers that are no longer configured", async () => {
    const client = createClient()
    const replies = Array.from({ length: 13 }, () => client.request(false, "accounts/G"))
    await vi.advanceTimersByTimeAsync(0)
    client.configure({ mainnet: [stellarx], testnet: [] })
    await vi.advanceTimersByTimeAsync(5000)

    expect((await replies[12]).server).toBe(stellarx)
    expect(askedForData().filter(server => server === sdf)).toHaveLength(12)
  })

  test("waits until it is configured", async () => {
    const client = createHorizonClient({ fetch: fakeFetch })
    const reply = client.request(true, "accounts/G")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requests).toEqual([])

    client.configure({ mainnet, testnet: [testnetServer] })
    expect((await reply).server).toBe(testnetServer)
  })

  test("limits the requests per server", async () => {
    const client = createClient()
    const start = Date.now()
    const replies = Array.from({ length: 30 }, () => client.request(false, "accounts/G"))
    replies.push(client.request(true, "accounts/G"))
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all(replies)

    const sentWithin = (server: string, from: number, to: number) =>
      requests.filter(({ server: s, at }) => s === server && at - start >= from && at - start < to).length
    expect([0, 1000, 2000].map(from => sentWithin(sdf, from, from + 1000))).toEqual([12, 12, 6])
    expect(sentWithin(testnetServer, 0, 1000)).toBe(1)
  })

  test("leaves the servers alone if the caller aborts", async () => {
    behaviour = { [sdf]: "hang" }
    const client = createClient()
    const controller = new AbortController()
    const reply = client.request(false, "accounts/G", { init: { signal: controller.signal } })
    const result = expect(reply).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await result

    expect(askedForData()).toEqual([sdf])
    expect(await client.pickServer(false)).toBe(sdf)
  })
})

describe("onOneServer", () => {
  const task: Parameters<HorizonClient["onOneServer"]>[2] = async (request, server) => {
    await request("accounts/G/transactions")
    await request("accounts/G/effects")
    return server
  }

  test("starts again with the next server if any request fails", async () => {
    const client = createClient()
    const result = client.onOneServer(false, undefined, async (request, server) => {
      await request("accounts/G/transactions")
      if (server === sdf) behaviour = { [sdf]: 500 }
      await request("accounts/G/effects")
      return server
    })
    expect(await result).toBe(stellarx)
    expect(askedForData()).toEqual([sdf, sdf, stellarx, stellarx])
  })

  test("starts again with the next server if the answers do not fit together", async () => {
    const client = createClient()
    const result = client.onOneServer(false, undefined, async (request, server) => {
      await request("accounts/G/effects")
      if (server === sdf) throw Error("Too far behind")
      return server
    })
    expect(await result).toBe(stellarx)
    // It did answer, so it is still the preferred one
    expect(await client.pickServer(false)).toBe(sdf)
    await expect(client.onOneServer(false, undefined, () => Promise.reject(Error("Never")))).rejects.toThrow("Never")
  })

  test("needs a server whose history reaches back to the cursor", async () => {
    elderLedgers = { [sdf]: 50, [stellarx]: 5, [lobstr]: 50 }
    const client = createClient()
    expect(await client.onOneServer(false, cursorIn(10), task)).toBe(stellarx)
    behaviour = { [stellarx]: 410 }
    await expect(client.onOneServer(false, cursorIn(10), task)).rejects.toMatchObject({
      name: "HistoryUnavailableError"
    })
  })
})

describe("withServer", () => {
  const badGateway = Object.assign(Error(""), { response: "<html>" })
  const tooManyRequests = Object.assign(Error("Too Many Requests"), { response: { status: 429 } })

  test.each([new TypeError("Failed to fetch"), Error("Network Error"), badGateway, tooManyRequests])(
    "tries the next server after: %s",
    async error => {
      const client = createClient()
      const task = vi.fn(async (server: string) => {
        if (server === sdf) throw error
        return server
      })
      expect(await client.withServer(false, task)).toBe(stellarx)
      expect(await client.pickServer(false)).toBe(stellarx)
    }
  )

  test("passes on other errors at once", async () => {
    const client = createClient()
    const notFound = Object.assign(Error("Not Found"), { response: { status: 404 } })
    const bug = new TypeError("Cannot read properties of undefined")

    for (const error of [notFound, bug]) {
      const task = vi.fn(() => Promise.reject(error))
      await expect(client.withServer(false, task)).rejects.toBe(error)
      expect(task).toHaveBeenCalledTimes(1)
    }
    expect(await client.pickServer(false)).toBe(sdf)
  })
})

describe("history", () => {
  // As in spec 3.2: LOBSTR, here the preferred server, starts in December and the others earlier
  const april = 100
  const december = 200
  const servers = { mainnet: [lobstr, sdf, stellarx], testnet: [] }

  beforeEach(() => {
    elderLedgers = { [lobstr]: december, [sdf]: 50, [stellarx]: 50 }
  })

  test.each([
    ["newer than an April transaction", "order=asc", cursorIn(april)],
    ["newer than an April effect", "order=asc", `${cursorIn(april)}-1`],
    ["older than an April transaction", "order=desc", cursorIn(april)],
    ["older than an April effect", "order=desc", `${cursorIn(april)}-1`]
  ])("does not ask a server with short history for records %s", async (_, query, cursor) => {
    const client = createClient(servers)
    expect((await client.request(false, `accounts/G/effects?${query}`, { cursor })).server).toBe(sdf)
    expect(await client.pickServer(false, cursor)).toBe(sdf)
    expect(askedForData()).toEqual([sdf])
  })

  test("an empty page older than the oldest record of a server with short history is not the end", async () => {
    const client = createClient(servers)
    const cursor = cursorIn(december)
    expect((await client.request(false, "accounts/G/transactions", { cursor })).server).toBe(lobstr)
    expect(await client.isEndOfHistory(false, lobstr)).toBe(false)
    expect(await client.isEndOfHistory(false, sdf)).toBe(true)
  })

  test("a cursor of now can be used anywhere", async () => {
    expect(await createClient(servers).pickServer(false, "now")).toBe(lobstr)
    expect(requests).toEqual([])
  })

  test("asks the next server after a 410, as history may have been removed meanwhile", async () => {
    const client = createClient(servers)
    await client.getServerInfo(lobstr)
    behaviour = { [lobstr]: 410 }
    const cursor = cursorIn(december)
    expect((await client.request(false, "accounts/G/transactions", { cursor })).server).toBe(sdf)
  })

  test("rejects with HistoryUnavailableError if every server answered and none reaches back", async () => {
    const client = createClient(servers)
    await expect(client.request(false, "accounts/G", { cursor: cursorIn(10) })).rejects.toMatchObject({
      name: "HistoryUnavailableError"
    })
    expect(askedForData()).toEqual([])
  })

  test("rejects with an ordinary error if a server that may reach back is down", async () => {
    behaviour = { [stellarx]: "down" }
    const client = createClient(servers)
    await expect(client.request(false, "accounts/G", { cursor: cursorIn(10) })).rejects.toThrow("Failed to fetch")
  })

  test("the end is unknown while the server with the longest history is down", async () => {
    elderLedgers[stellarx] = 40
    behaviour = { [stellarx]: "down" }
    const client = createClient(servers)
    expect(await client.isEndOfHistory(false, sdf)).toBe(false)

    // It is not asked again while it is unhealthy
    const requestsBefore = requests.length
    expect(await client.isEndOfHistory(false, sdf)).toBe(false)
    expect(requests).toHaveLength(requestsBefore)

    behaviour = {}
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await client.isEndOfHistory(false, sdf)).toBe(false)
    expect(await client.isEndOfHistory(false, stellarx)).toBe(true)
  })

  test("a failed request for newer infos does not lose the known ones", async () => {
    const client = createClient(servers)
    expect(await client.isEndOfHistory(false, sdf)).toBe(true)
    behaviour = { [lobstr]: 500, [sdf]: 500, [stellarx]: 500 }
    // The second one starts while the first one is still running
    const failing = [client.getServerInfo(stellarx, 0), client.getServerInfo(stellarx, 0)]
    expect((await Promise.allSettled(failing)).map(({ status }) => status)).toEqual(["rejected", "rejected"])
    expect(await client.isEndOfHistory(false, sdf)).toBe(true)

    // And a failure is never kept
    await vi.advanceTimersByTimeAsync(3_600_000)
    await expect(client.getServerInfo(stellarx)).rejects.toThrow()
    await expect(client.getServerInfo(stellarx)).rejects.toThrow()
    behaviour = {}
    expect((await client.getServerInfo(stellarx)).elderLedger).toBe(50)
  })

  test("keeps server infos for an hour, or as long as requested", async () => {
    const client = createClient(servers)
    expect(await client.getServerInfo(sdf)).toEqual({
      elderLedger: 50,
      latestLedger: 1000,
      latestLedgerClosedAt: Date.parse("2026-01-01T00:00:00Z") / 1000
    })
    await vi.advanceTimersByTimeAsync(60 * 60_000 - 1)
    await client.getServerInfo(sdf)
    expect(requests).toHaveLength(1)
    await client.getServerInfo(sdf, 5000)
    expect(requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await client.getServerInfo(sdf)
    expect(requests).toHaveLength(3)
  })

  test("does not remember a failed request for server infos", async () => {
    const client = createClient(servers)
    behaviour = { [sdf]: "down" }
    await expect(client.getServerInfo(sdf)).rejects.toThrow()
    behaviour = {}
    expect((await client.getServerInfo(sdf)).elderLedger).toBe(50)
  })
})
