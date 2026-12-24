import { expect, test } from "vitest"
import { getEffectKey, isWorthNotifying } from "./effect-notifications"

const appStartedAt = Date.parse("2026-01-01T12:00:00Z")
const oldEffect = { created_at: "2026-01-01T11:59:59Z", paging_token: "100-1" }
const newEffect = { created_at: "2026-01-01T12:00:05Z", paging_token: "200-1" }

test("ignores an old effect at startup", () => {
  expect(isWorthNotifying("1", oldEffect, appStartedAt, new Set())).toBe(false)
})

test("notifies for a new effect", () => {
  expect(isWorthNotifying("1", newEffect, appStartedAt, new Set())).toBe(true)
})

test("ignores the same effect the second time, but not the next one", () => {
  const handled = new Set([getEffectKey("1", newEffect)])
  expect(isWorthNotifying("1", newEffect, appStartedAt, handled)).toBe(false)
  expect(isWorthNotifying("1", { ...newEffect, paging_token: "200-2" }, appStartedAt, handled)).toBe(true)
})

test("tells accounts apart", () => {
  expect(isWorthNotifying("2", newEffect, appStartedAt, new Set([getEffectKey("1", newEffect)]))).toBe(true)
})
