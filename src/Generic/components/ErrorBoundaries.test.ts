import { expect, test, vi } from "vitest"
import { createCache } from "../hooks/_caches"
import { getRetryDelay } from "./ErrorBoundaries"

vi.mock("~App/contexts/notifications", () => ({ trackError: vi.fn() }))

test("retries after load errors, and waits longer every time", async () => {
  const error = Error("Failed to fetch")
  const cache = createCache<string, string, string>(key => key)
  try {
    cache.suspend("key", () => Promise.reject(error))
  } catch (promise) {
    await expect(promise).rejects.toBe(error)
  }

  expect(getRetryDelay(error, 0)).toBeGreaterThanOrEqual(1000)
  expect(getRetryDelay(error, 3)).toBeGreaterThanOrEqual(8000)
})

test("does not retry after ordinary errors", () => {
  expect(getRetryDelay(Error("Cannot read properties of undefined"), 0)).toBe(undefined)
})
