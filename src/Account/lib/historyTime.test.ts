import i18n from "i18next"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import account from "../../../i18n/locales/en/account.json"
import generic from "../../../i18n/locales/en/generic.json"
import { getDayText, getRowTimeText } from "./historyTime"

const now = new Date("2026-03-30T10:00:00+02:00").getTime()
const t = i18n.t.bind(i18n)
const clock = (time: string) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

beforeAll(async () => {
  vi.stubEnv("TZ", "Europe/Podgorica")
  await i18n.init({ lng: "en", resources: { en: { translation: { account, generic } } } })
})
afterAll(() => void vi.unstubAllEnvs())

// The clocks went forward on 29 March, so that day had 23 hours
test.each([
  ["2026-03-30T10:00:30+02:00", "Today", "now"],
  ["2026-03-30T09:59:30+02:00", "Today", "now"],
  ["2026-03-30T09:55:00+02:00", "Today", "5 min ago"],
  ["2026-03-30T00:00:00+02:00", "Today", "10 h ago"],
  ["2026-03-29T23:59:59+02:00", "Yesterday", null],
  ["2026-03-29T00:00:00+01:00", "Yesterday", null],
  ["2026-03-28T23:59:59+01:00", "28 March", null],
  ["2026-01-01T00:00:00+01:00", "1 January", null],
  ["2025-12-31T23:59:59+01:00", "31 December 2025", null]
])("%s is at %s", (time, day, relativeTime) => {
  expect(getDayText(time, now, "en-GB", t)).toBe(day)
  expect(getRowTimeText(time, now, false, t)).toBe(relativeTime || clock(time))
})

test("the heading is in the language of the app", () => {
  expect(getDayText("2026-03-28T12:00:00+01:00", now, "ru", t)).toBe("28 марта")
})

test("without headings, the time of an earlier day has its date", () => {
  expect(getRowTimeText("2026-03-30T09:55:00+02:00", now, true, t)).toBe("5 min ago")
  expect(getRowTimeText("2026-03-28T12:00:00+01:00", now, true, t)).toMatch(/28/)
})
