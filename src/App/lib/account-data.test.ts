import { beforeEach, expect, test, vi } from "vitest"
import { deleteCachedData, isCachedDataUnused, updateSavedAccounts } from "./account-data"

const deleteAccountData = vi.hoisted(() => vi.fn())
const setWalletAccounts = vi.hoisted(() => vi.fn())
const trackError = vi.hoisted(() => vi.fn())
vi.mock("~Generic/lib/cache-db", () => ({ deleteAccountData }))
vi.mock("~Workers/worker-controller", () => ({ workers: Promise.resolve({ netWorker: { setWalletAccounts } }) }))
vi.mock("../contexts/notifications", () => ({ trackError }))

const entry = (id: string, accountID: string, testnet = false) => ({ accountID, id, testnet })
const removed = entry("1", "GA")

beforeEach(() => {
  vi.resetAllMocks()
})

test.each([
  ["no other entry", [], true],
  ["another account", [entry("2", "GB")], true],
  ["only a testnet entry", [entry("2", "GA", true)], true],
  ["another mainnet entry", [entry("2", "GA")], false]
])("cached data is unused with %s", (_, others, unused) => {
  expect(isCachedDataUnused(removed, [removed, ...others])).toBe(unused)
})

test("a co-signer entry uses the data of the shared account, not of its own key", () => {
  const cosigner = { ...entry("2", "GA"), cosignerOf: "GA", publicKey: "GB" }
  expect(isCachedDataUnused(removed, [removed, cosigner])).toBe(false)
  expect(isCachedDataUnused(entry("3", "GB"), [entry("3", "GB"), cosigner])).toBe(true)
})

test("a testnet account has no cached data", async () => {
  await deleteCachedData(entry("1", "GA", true), [])
  expect(deleteAccountData).not.toHaveBeenCalled()
})

test("reports a failure instead of rejecting", async () => {
  const error = Error("Not allowed")
  deleteAccountData.mockRejectedValue(error)
  await deleteCachedData(removed, [removed])
  expect(deleteAccountData).toHaveBeenCalledWith("GA")
  expect(trackError).toHaveBeenCalledWith(error)
})

test("only mainnet accounts are saved, and a co-signer's shared account", async () => {
  await updateSavedAccounts([removed, entry("2", "GB", true), { ...entry("3", "GC"), publicKey: "GD" } as any])
  expect(setWalletAccounts).toHaveBeenCalledWith(["GA", "GC"])
})

test("the worker stops saving an account before its data is deleted", async () => {
  await deleteCachedData(removed, [removed, entry("2", "GB")])
  expect(setWalletAccounts).toHaveBeenCalledWith(["GB"])
  expect(setWalletAccounts.mock.invocationCallOrder[0]).toBeLessThan(deleteAccountData.mock.invocationCallOrder[0])
})
