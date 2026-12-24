import "fake-indexeddb/auto"
import { IDBFactory } from "fake-indexeddb"
import { deleteDB, openDB } from "idb"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { Snapshot, StoredHistoryEntry } from "./cache-db"

type CacheDB = typeof import("./cache-db")
let db: CacheDB

const transaction = (pagingToken: string, more: Partial<StoredHistoryEntry> = {}): StoredHistoryEntry => ({
  pagingToken,
  createdAt: "2026-01-01T00:00:00Z",
  effects: [{ operation: 1, amounts: [{ asset: "XLM", amount: "1" }] }],
  transaction: { hash: `hash-${pagingToken}`, envelopeXdr: "AAAA" },
  ...more
})
const snapshot = (accountID: string, ledger: number, value: unknown = `ledger ${ledger}`): Snapshot => ({
  type: "account",
  accountID,
  value,
  fetchedAt: 1,
  ledger
})
const tokens = async (accountID: string, options: { before?: string; limit: number } = { limit: 100 }) =>
  (await db.readTransactions(accountID, options)).map(({ pagingToken }) => pagingToken)

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory())
  // Forgets the connection to the previous database
  vi.resetModules()
  db = await import("./cache-db")
})
afterEach(() => vi.unstubAllGlobals())

describe("history", () => {
  test("sorts tokens of different length as numbers", async () => {
    await db.saveTransactions("GA", ["100", "9", "1000000000000000000", "20"].map(token => transaction(token)))
    expect(await tokens("GA")).toEqual(["1000000000000000000", "100", "20", "9"])
    expect(await db.readHistoryRange("GA")).toEqual({
      newest: "1000000000000000000",
      oldest: "9",
      endReached: false
    })
  })

  test("reads page by page", async () => {
    await db.saveTransactions("GA", ["8", "9", "10", "11"].map(token => transaction(token)))
    expect(await tokens("GA", { limit: 2 })).toEqual(["11", "10"])
    expect(await tokens("GA", { before: "10", limit: 2 })).toEqual(["9", "8"])
    expect(await tokens("GA", { before: "8", limit: 2 })).toEqual([])
    expect(await tokens("GA", { limit: 0 })).toEqual([])
  })

  test("an account without history has no range", async () => {
    await db.saveTransactions("GB", [transaction("1")])
    expect(await db.readHistoryRange("GA")).toEqual({ newest: undefined, oldest: undefined, endReached: false })
  })

  test("remembers that the end was reached", async () => {
    await db.saveTransactions("GA", [transaction("5")], { endReached: true })
    await db.saveTransactions("GA", [transaction("6")])
    expect(await db.readHistoryRange("GA")).toEqual({ newest: "6", oldest: "5", endReached: true })
    expect((await db.readHistoryRange("GB")).endReached).toBe(false)

    await db.clearHistory("GA")
    expect(await db.readHistoryRange("GA")).toEqual({ newest: undefined, oldest: undefined, endReached: false })
  })

  test("pages can overlap", async () => {
    await db.saveTransactions("GA", [transaction("5")])
    await db.saveTransactions("GA", [transaction("5"), transaction("6")])
    expect(await db.readTransactions("GA", { limit: 3 })).toEqual([transaction("6"), transaction("5")])
  })

  test("a page that cannot be saved completely changes nothing", async () => {
    await db.saveTransactions("GA", [transaction("5")])
    // Functions cannot be stored
    const broken = transaction("7", { effects: [() => undefined] as any })

    await expect(
      db.saveTransactions("GA", [transaction("6"), broken, transaction("8")], { endReached: true })
    ).rejects.toThrow()
    expect(await tokens("GA")).toEqual(["5"])
    expect(await db.readHistoryRange("GA")).toEqual({ newest: "5", oldest: "5", endReached: false })
  })
})

describe("snapshots", () => {
  test("returns those that exist", async () => {
    await db.saveSnapshot(snapshot("GA", 5))
    await db.saveSnapshot({ ...snapshot("GA", 5), type: "offers", value: [] })
    await db.saveSnapshot(snapshot("GB", 6))
    expect(await db.readSnapshots("account", ["GB", "GC", "GA"])).toEqual([snapshot("GB", 6), snapshot("GA", 5)])
    expect(await db.readSnapshots("offers", ["GA", "GB"])).toMatchObject([{ accountID: "GA", value: [] }])
  })

  test("ignores an older ledger, but not the same one", async () => {
    await db.saveSnapshot(snapshot("GA", 5))
    await db.saveSnapshot(snapshot("GA", 4))
    expect(await db.readSnapshots("account", ["GA"])).toEqual([snapshot("GA", 5)])
    await db.saveSnapshot(snapshot("GA", 5, "again"))
    expect(await db.readSnapshots("account", ["GA"])).toEqual([snapshot("GA", 5, "again")])
  })
})

test("deletes everything of one account only", async () => {
  for (const accountID of ["GA", "GB"]) {
    await db.saveSnapshot(snapshot(accountID, 5))
    await db.saveSnapshot({ ...snapshot(accountID, 5), type: "offers" })
    await db.saveTransactions(accountID, [transaction("1"), transaction("2")], { endReached: true })
  }
  await db.deleteAccountData("GA")

  expect(await db.readSnapshots("account", ["GA", "GB"])).toEqual([snapshot("GB", 5)])
  expect(await db.readSnapshots("offers", ["GA", "GB"])).toHaveLength(1)
  expect(await db.readHistoryRange("GA")).toEqual({ newest: undefined, oldest: undefined, endReached: false })
  expect(await db.readHistoryRange("GB")).toEqual({ newest: "2", oldest: "1", endReached: true })
})

describe("without a usable database", () => {
  const failing = {
    open() {
      throw new DOMException("Not allowed", "SecurityError")
    }
  }

  test.each([
    ["missing", undefined],
    ["failing on open", failing]
  ])("%s: snapshots are empty, and history writes reject", async (_, indexedDB) => {
    vi.stubGlobal("indexedDB", indexedDB)
    await db.saveSnapshot(snapshot("GA", 5))
    expect(await db.readSnapshots("account", ["GA"])).toEqual([])
    await expect(db.saveTransactions("GA", [transaction("1")])).rejects.toThrow()
    await expect(db.clearHistory("GA")).rejects.toThrow()
  })

  test("works again as soon as it can be opened", async () => {
    const working = indexedDB
    vi.stubGlobal("indexedDB", failing)
    await expect(db.saveTransactions("GA", [transaction("1")])).rejects.toThrow()
    vi.stubGlobal("indexedDB", working)
    await db.saveTransactions("GA", [transaction("1")])
    expect(await tokens("GA")).toEqual(["1"])
  })
})

test("lets another tab upgrade the database while it is in use", async () => {
  await db.saveSnapshot(snapshot("GA", 5))
  const newer = await openDB("sunce-cache", 3)
  expect(newer.version).toBe(3)

  // This tab has the old version of the app, and goes on without the database
  expect(await db.readSnapshots("account", ["GA"])).toEqual([])
  newer.close()
  await deleteDB("sunce-cache")
  await db.saveSnapshot(snapshot("GA", 6))
  expect(await db.readSnapshots("account", ["GA"])).toEqual([snapshot("GA", 6)])
})

test("an update from version 1 keeps balances and orders, but no history", async () => {
  const old = await openDB("sunce-cache", 1, {
    upgrade(database) {
      database.createObjectStore("snapshots")
      database.createObjectStore("transactions")
    }
  })
  for (const accountID of ["GA", "GB"]) {
    await old.put("snapshots", snapshot(accountID, 5), ["account", accountID])
    await old.put("snapshots", { ...snapshot(accountID, 5), type: "offers" }, ["offers", accountID])
    await old.put("snapshots", { type: "historyEnd", accountID }, ["historyEnd", accountID])
    await old.put("transactions", { hash: "a", pagingToken: "5" }, [accountID, "5".padStart(20, "0")])
  }
  old.close()

  for (const accountID of ["GA", "GB"]) {
    expect(await db.readHistoryRange(accountID)).toEqual({ newest: undefined, oldest: undefined, endReached: false })
    expect(await tokens(accountID)).toEqual([])
  }
  expect(await db.readSnapshots("account", ["GA", "GB"])).toEqual([snapshot("GA", 5), snapshot("GB", 5)])
  expect(await db.readSnapshots("offers", ["GA", "GB"])).toHaveLength(2)
  await db.saveTransactions("GA", [transaction("7")])
  expect(await tokens("GA")).toEqual(["7"])
})
