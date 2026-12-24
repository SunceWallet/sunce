import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { StoredTransaction } from "~Generic/lib/cache-db"
import { createMemoryHistoryStore } from "../lib/memory-history-store"
import { createSavedHistoryStore } from "./history-store"
import { HistoryStore } from "./history-sync"

const transaction = (pagingToken: string) => ({ hash: `h${pagingToken}`, pagingToken } as StoredTransaction)
const fail = () => Promise.reject(Error("The database is broken"))
const saved = async (from: HistoryStore, accountID = "GA") =>
  (await from.readTransactions(accountID, { limit: 100 })).map(({ pagingToken }) => pagingToken)

let database: HistoryStore
let walletAccounts: string[]
let store: HistoryStore

beforeEach(() => {
  database = createMemoryHistoryStore()
  walletAccounts = ["GA", "GB"]
  store = createSavedHistoryStore(database, async accountID => walletAccounts.includes(accountID))
})
afterEach(() => vi.useRealTimers())

test("uses the database for accounts of the wallet only", async () => {
  await store.saveTransactions("GA", [transaction("1")])
  await store.saveTransactions("GX", [transaction("2")])
  expect(await saved(database, "GA")).toEqual(["1"])
  expect(await saved(database, "GX")).toEqual([])
  expect(await saved(store, "GX")).toEqual(["2"])

  // A sync that was still running when the account was removed must not bring its data back
  walletAccounts = []
  await store.saveTransactions("GA", [transaction("3")])
  expect(await saved(database, "GA")).toEqual(["1"])
})

test("a full database can still be read, and leaves no hole", async () => {
  await store.saveTransactions("GA", [transaction("1"), transaction("2")], { endReached: true })
  await store.saveTransactions("GB", [transaction("5")])
  database.saveTransactions = fail

  await store.saveTransactions("GA", [transaction("3")])
  expect(await saved(store)).toEqual(["3", "2", "1"])
  expect(await store.readHistoryRange("GA")).toEqual({ endReached: true, newest: "3", oldest: "1" })
  expect(await saved(store, "GB")).toEqual(["5"])
  expect(await saved(database)).toEqual(["2", "1"])
})

test("works without a database, and with one that never answers", async () => {
  database.readHistoryRange = database.readTransactions = database.saveTransactions = fail
  await store.saveTransactions("GA", [transaction("1")])
  expect(await saved(store)).toEqual(["1"])

  vi.useFakeTimers()
  const never = () => new Promise<never>(() => undefined)
  database.readHistoryRange = database.readTransactions = database.saveTransactions = never
  store = createSavedHistoryStore(database, async () => true)
  const saving = store.saveTransactions("GA", [transaction("1")])
  await vi.advanceTimersByTimeAsync(10_000)
  await saving
  expect(await saved(store)).toEqual(["1"])
})

test("effects of a transaction that is gone do not count as a broken database", async () => {
  await expect(store.saveTransactionEffects("GA", "1", [])).rejects.toThrow()
  await store.saveTransactions("GA", [transaction("2")])
  expect(await saved(database)).toEqual(["2"])
})
