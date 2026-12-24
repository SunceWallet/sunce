import "fake-indexeddb/auto"
import { beforeEach, describe, expect, test, vi } from "vitest"
import * as cacheDB from "~Generic/lib/cache-db"
import type { StoredTransaction } from "~Generic/lib/cache-db"
import { CustomError } from "~Generic/lib/errors"
import { createMemoryHistoryStore } from "../lib/memory-history-store"
import { createHistorySync, HistoryStore } from "./history-sync"

const delays: number[] = []
vi.mock("~Generic/lib/promise", () => ({
  delay: async (ms: number) => {
    delays.push(ms)
    onDelay()
  }
}))
let onDelay = () => undefined as void

let lastAccount = 0
let accountID = ""

beforeEach(() => {
  accountID = `G${++lastAccount}`
  delays.length = 0
  onDelay = () => undefined
})

/** Oldest first. The tokens have different lengths */
function createServer(count: number) {
  const history: StoredTransaction[] = []
  const server = {
    history,
    /** How many of the latest it does not know yet */
    lag: 0,
    /** Index of the oldest one it still has */
    elder: 0,
    /** Decides for each request whether it fails */
    fail: (() => undefined) as (request: number) => Error | undefined,
    requests: 0,

    add(more: number) {
      for (let i = 0; i < more; i++) {
        const pagingToken = String((history.length + 1) * 7)
        history.push({
          hash: `${accountID}-${pagingToken}`,
          pagingToken,
          envelopeXdr: "",
          createdAt: "",
          sourceAccount: "",
          sourceAccountSequence: ""
        })
      }
    },

    async fetchPage(_: string, { cursor, limit, order }: { cursor?: string; limit: number; order: "asc" | "desc" }) {
      const error = server.fail(server.requests++)
      if (error) throw error
      const position = cursor ? history.findIndex(({ pagingToken }) => pagingToken === cursor) : undefined
      if (position !== undefined && position < server.elder) {
        throw CustomError("HistoryUnavailableError", "No Horizon server has the history from this time anymore")
      }

      const known = history.slice(server.elder, Math.max(history.length - server.lag, server.elder))
      const following =
        order === "asc"
          ? known.slice(position === undefined ? 0 : position + 1 - server.elder)
          : known.slice(0, position === undefined ? undefined : position - server.elder).reverse()
      const transactions = following.slice(0, limit)
      return { transactions, endOfHistory: order === "desc" && transactions.length < limit }
    }
  }
  server.add(count)
  return server
}
type Server = ReturnType<typeof createServer>

const stores: [string, () => HistoryStore][] = [
  ["the database", () => cacheDB],
  ["memory", createMemoryHistoryStore]
]

describe.each(stores)("with %s", (_, createStore) => {
  function setup(count: number) {
    const server = createServer(count)
    const store = { ...createStore() }
    const restart = () => createHistorySync({ store, fetchPage: server.fetchPage })
    return { server, store, sync: restart(), restart }
  }

  /** The saved hashes are one unbroken part of the server's list. Returns it as indexes of the first and last one */
  async function savedPart({ history, elder }: Server, store: HistoryStore) {
    const saved = (await store.readTransactions(accountID, { limit: 1e6 })).map(({ hash }) => hash).reverse()
    const start = saved.length > 0 ? history.findIndex(({ hash }) => hash === saved[0]) : 0
    expect(saved).toEqual(history.slice(start, start + saved.length).map(({ hash }) => hash))

    const range = await store.readHistoryRange(accountID)
    expect(range.newest).toBe(history[start + saved.length - 1]?.pagingToken)
    expect(range.oldest).toBe(saved.length > 0 ? history[start].pagingToken : undefined)
    // Never claims to be complete if it is not
    if (range.endReached) expect(start).toBeLessThanOrEqual(elder)
    return saved.length > 0 ? [start, start + saved.length - 1] : []
  }

  test("the first sync saves the newest page", async () => {
    const { server, store, sync } = setup(120)
    expect(await sync.syncNewer(accountID)).toEqual({ added: 50, restarted: false })
    expect(await savedPart(server, store)).toEqual([70, 119])
  })

  test("saves all newer pages", async () => {
    const { server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(130)
    expect(await sync.syncNewer(accountID)).toEqual({ added: 130, restarted: false })
    expect(await savedPart(server, store)).toEqual([0, 139])
    expect(await sync.syncNewer(accountID)).toEqual({ added: 0, restarted: false })
  })

  test("continues after an interruption, also in a new session", async () => {
    const { restart, server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(130)
    server.fail = request => (request === 2 ? Error("Connection lost") : undefined)
    await expect(sync.syncNewer(accountID)).rejects.toThrow("Connection lost")
    expect(await savedPart(server, store)).toEqual([0, 59])

    expect(await restart().syncNewer(accountID)).toEqual({ added: 80, restarted: false })
    expect(await savedPart(server, store)).toEqual([0, 139])
  })

  test("tries again until the expected transaction arrives", async () => {
    const { server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(1)
    server.lag = 1
    onDelay = () => void (server.lag = delays.length < 2 ? 1 : 0)
    expect(await sync.syncNewer(accountID, server.history[10].hash)).toEqual({ added: 1, restarted: false })
    expect(delays).toEqual([500, 1000])
    expect(await savedPart(server, store)).toEqual([0, 10])
  })

  test("gives up waiting for a transaction after 5 more attempts", async () => {
    const { server, store, sync } = setup(10)
    expect(await sync.syncNewer(accountID, "missing")).toEqual({ added: 10, restarted: false })
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000])
    expect(server.requests).toBe(6)
    expect(await savedPart(server, store)).toEqual([0, 9])
  })

  test("a failed write leaves no hole", async () => {
    const { server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(130)
    const save = store.saveTransactions
    let writes = 0
    store.saveTransactions = async (...args) => {
      if (++writes === 2) throw Error("The disk is full")
      return save(...args)
    }
    await expect(sync.syncNewer(accountID)).rejects.toThrow("The disk is full")
    expect(await savedPart(server, store)).toEqual([0, 59])
    await sync.syncNewer(accountID)
    expect(await savedPart(server, store)).toEqual([0, 139])
  })

  test("calls at the same time wait for each other, also after a failure", async () => {
    const { server, store, sync } = setup(120)
    server.fail = request => (request === 0 ? Error("Connection lost") : undefined)
    const results = await Promise.allSettled([
      sync.syncNewer(accountID),
      sync.syncNewer(accountID),
      sync.loadOlder(accountID),
      sync.syncNewer(accountID)
    ])
    expect(results.map(result => (result.status === "fulfilled" ? result.value.added : result.status))).toEqual([
      "rejected",
      50,
      50,
      0
    ])
    expect(await savedPart(server, store)).toEqual([20, 119])
  })

  test("loads older pages up to the end", async () => {
    const { server, store, sync } = setup(120)
    await sync.syncNewer(accountID)
    expect(await sync.loadOlder(accountID)).toEqual({ added: 50, endReached: false })
    expect(await sync.loadOlder(accountID)).toEqual({ added: 20, endReached: true })
    expect(await savedPart(server, store)).toEqual([0, 119])

    const { requests } = server
    expect(await sync.loadOlder(accountID)).toEqual({ added: 0, endReached: true })
    expect(server.requests).toBe(requests)
  })

  test("a short page is not the end if the server does not confirm it", async () => {
    const { server, store } = setup(60)
    const fetchPage: Server["fetchPage"] = async (...args) => ({
      ...(await server.fetchPage(...args)),
      endOfHistory: false
    })
    const sync = createHistorySync({ store, fetchPage })
    await sync.syncNewer(accountID)
    expect(await sync.loadOlder(accountID)).toEqual({ added: 10, endReached: false })
    expect(await sync.loadOlder(accountID)).toEqual({ added: 0, endReached: false })
    expect((await store.readHistoryRange(accountID)).endReached).toBe(false)
  })

  test("the end of an empty history is not the end of a later one", async () => {
    const { server, store, sync } = setup(0)
    expect(await sync.loadOlder(accountID)).toEqual({ added: 0, endReached: true })
    server.add(120)
    await sync.syncNewer(accountID)
    expect(await savedPart(server, store)).toEqual([70, 119])
    expect((await store.readHistoryRange(accountID)).endReached).toBe(false)
  })

  test("starts again if no server reaches back to the newest one", async () => {
    const { server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(200)
    server.elder = 100
    expect(await sync.syncNewer(accountID)).toEqual({ added: 50, restarted: true })
    expect(await savedPart(server, store)).toEqual([160, 209])
    expect((await store.readHistoryRange(accountID)).endReached).toBe(false)
  })

  test("keeps the history if starting again fails", async () => {
    const { server, store, sync } = setup(10)
    await sync.syncNewer(accountID)
    server.add(200)
    server.elder = 100
    server.fail = request => (request === 2 ? Error("Connection lost") : undefined)
    await expect(sync.syncNewer(accountID)).rejects.toThrow("Connection lost")
    expect(await savedPart(server, store)).toEqual([0, 9])
  })

  test("keeps history that is older than that of all servers", async () => {
    const { server, store, sync } = setup(60)
    await sync.syncNewer(accountID)
    server.elder = 30
    expect(await sync.loadOlder(accountID)).toEqual({ added: 0, endReached: true })
    expect(await savedPart(server, store)).toEqual([10, 59])
  })

  test("any other error changes nothing", async () => {
    const { server, store, sync } = setup(60)
    await sync.syncNewer(accountID)
    server.add(5)
    server.fail = () => Error("All servers are down")
    await expect(sync.syncNewer(accountID)).rejects.toThrow("All servers are down")
    await expect(sync.loadOlder(accountID)).rejects.toThrow("All servers are down")
    expect(await savedPart(server, store)).toEqual([10, 59])
  })

  test("random sequences never leave a hole", async () => {
    const firstSeed = Math.floor(Math.random() * 1e9)

    for (let seed = firstSeed; seed < firstSeed + 300; seed++) {
      let state = seed
      // A linear congruential generator, so that a failure can be repeated
      const random = (max: number) => {
        state = (state * 1664525 + 1013904223) % 2 ** 32
        return Math.floor((state / 2 ** 32) * max)
      }
      accountID = `${_}-${seed}`
      const { restart, server, store } = setup(random(3) * random(80))
      const save = store.saveTransactions
      store.saveTransactions = async (...args) => {
        if (random(8) === 0) throw Error("The disk is full")
        return save(...args)
      }
      server.fail = () => (random(8) === 0 ? Error("Connection lost") : undefined)
      let sync = restart()

      try {
        for (let steps = 1 + random(12); steps > 0; steps--) {
          server.lag = random(4) === 0 ? random(5) : 0
          // Servers only ever drop old history
          if (random(12) === 0) server.elder = Math.max(server.elder, random(server.history.length + 1))
          if (random(2) === 0) server.add(random(4) === 0 ? random(150) : random(5))
          if (random(5) === 0) sync = restart()

          const latest = server.history[server.history.length - 1]?.hash
          const actions = [
            () => sync.syncNewer(accountID),
            () => sync.syncNewer(accountID, latest),
            () => sync.loadOlder(accountID)
          ]
          await Promise.allSettled(Array.from({ length: 1 + random(3) }, () => actions[random(3)]()))
        }
        // Not after every step, as reading everything from the fake database is slow
        await savedPart(server, store)
      } catch (error) {
        throw Error(`Seed ${seed}: ${(error as Error).message}`)
      }
    }
  }, 30_000)
})
