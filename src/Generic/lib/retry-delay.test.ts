import { expect, test } from "vitest"
import { retryDelay } from "./retry-delay"

test("doubles from 1 s up to 60 s, plus at most 25%", () => {
  const seconds = [1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60]

  seconds.forEach((expected, attempt) => {
    expect(retryDelay(attempt, () => 0)).toBe(expected * 1000)
    expect(retryDelay(attempt, () => 1)).toBe(expected * 1250)
    expect(retryDelay(attempt)).toBeGreaterThanOrEqual(expected * 1000)
    expect(retryDelay(attempt)).toBeLessThanOrEqual(expected * 1250)
  })
})
