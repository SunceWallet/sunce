import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { trackError } from "~App/contexts/notifications"
import { createCache, isLoadError } from "./_caches"

vi.mock("~App/contexts/notifications", () => ({ trackError: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(trackError).mockClear()
})
afterEach(() => vi.useRealTimers())

function catchThrown(action: () => void): any {
  try {
    action()
  } catch (thrown) {
    return thrown
  }
  throw Error("Expected it to throw")
}

function createTestCache(fetcher: () => Promise<string>) {
  const cache = createCache<string, string, string>(key => key)
  return { cache, suspend: () => catchThrown(() => cache.suspend("key", fetcher)) }
}

test("throws a stored error for 1 s, then fetches again", async () => {
  const error = Error("Failed to fetch")
  const fetcher = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce("value")
  const { cache, suspend } = createTestCache(fetcher)

  await expect(suspend()).rejects.toBe(error)
  expect(suspend()).toBe(error)
  vi.advanceTimersByTime(999)
  expect(suspend()).toBe(error)
  expect(fetcher).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(1)
  await expect(suspend()).resolves.toBe("value")
  expect(cache.get("key")).toBe("value")
  expect(fetcher).toHaveBeenCalledTimes(2)
})

test("shares a pending request", () => {
  const fetcher = vi.fn(() => new Promise<string>(() => undefined))
  const { suspend } = createTestCache(fetcher)

  expect(suspend()).toBe(suspend())
  expect(fetcher).toHaveBeenCalledTimes(1)
})

test("reports a failure once, not for every retry", async () => {
  const { suspend } = createTestCache(() => Promise.reject(Error("Failed to fetch")))

  await expect(suspend()).rejects.toThrow()
  vi.advanceTimersByTime(1000)
  await expect(suspend()).rejects.toThrow()
  expect(trackError).toHaveBeenCalledTimes(1)
})

test("isLoadError tells failed requests from other errors", async () => {
  const error = Error("Failed to fetch")
  await expect(createTestCache(() => Promise.reject(error)).suspend()).rejects.toBe(error)

  expect(isLoadError(error)).toBe(true)
  expect(isLoadError(Error("Failed to fetch"))).toBe(false)
  expect(isLoadError(undefined)).toBe(false)
})
