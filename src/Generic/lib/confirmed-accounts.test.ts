import { beforeEach, expect, test, vi } from "vitest"

const MINUTE = 60_000
let store: typeof import("./confirmed-accounts")

beforeEach(async () => {
  vi.resetModules()
  store = await import("./confirmed-accounts")
})

test("data is confirmed for less than 2 minutes", () => {
  store.markChecked(false, "GA", 1000)
  expect(store.isConfirmed(false, "GA", 1000)).toBe(true)
  expect(store.isConfirmed(false, "GA", 1000 + 2 * MINUTE - 1)).toBe(true)
  expect(store.isConfirmed(false, "GA", 1000 + 2 * MINUTE)).toBe(false)
  store.markChecked(false, "GA", 1000 + 2 * MINUTE)
  expect(store.isConfirmed(false, "GA", 1000 + 2 * MINUTE)).toBe(true)
})

test("accounts and networks are separate", () => {
  store.markChecked(false, "GA", 1000)
  expect(store.isConfirmed(true, "GA", 1000)).toBe(false)
  expect(store.isConfirmed(false, "GB", 1000)).toBe(false)
  expect(store.lastChecked(true, "GA")).toBe(undefined)
})

test("clearing the confirmations keeps the age", () => {
  store.markChecked(false, "GA", 1000)
  store.clearConfirmations()
  expect(store.isConfirmed(false, "GA", 1000)).toBe(false)
  expect(store.lastChecked(false, "GA")).toBe(1000)
})

test("the age of a snapshot does not confirm, and does not replace a later check", () => {
  store.restoreLastChecked(false, "GA", 1000)
  expect(store.isConfirmed(false, "GA", 1000)).toBe(false)
  expect(store.lastChecked(false, "GA")).toBe(1000)

  store.markChecked(false, "GB", 5000)
  store.restoreLastChecked(false, "GB", 1000)
  expect(store.isConfirmed(false, "GB", 5000)).toBe(true)
  expect(store.lastChecked(false, "GB")).toBe(5000)
})

test("listeners hear of every change until they unsubscribe", () => {
  const listener = vi.fn()
  const unsubscribe = store.subscribeToConfirmations(listener)
  store.markChecked(false, "GA", 1000)
  store.clearConfirmations()
  expect(listener).toHaveBeenCalledTimes(2)
  unsubscribe()
  store.markChecked(false, "GA", 1000)
  expect(listener).toHaveBeenCalledTimes(2)
})
