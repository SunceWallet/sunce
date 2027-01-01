import i18n from "i18next"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import account from "../../../i18n/locales/en/account.json"
import generic from "../../../i18n/locales/en/generic.json"
import { getTimeText } from "./historyTime"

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
  ["2026-03-30T10:00:30+02:00", "now"],
  ["2026-03-30T09:59:30+02:00", "now"],
  ["2026-03-30T09:55:00+02:00", "5 min ago"],
  ["2026-03-30T00:00:00+02:00", "10 h ago"]
])("%s of today is relative: %s", (time, text) => {
  expect(getTimeText(time, now, "en-GB", t)).toBe(text)
})

test.each([
  ["2026-03-29T23:59:59+02:00", "Yesterday"],
  ["2026-03-29T00:00:00+01:00", "Yesterday"],
  ["2026-03-28T23:59:59+01:00", "28 Mar"],
  ["2026-01-01T00:00:00+01:00", "1 Jan"],
  ["2025-12-31T23:59:59+01:00", "31 Dec 2025"]
])("%s has its day and time: %s", (time, day) => {
  expect(getTimeText(time, now, "en-GB", t)).toBe(`${day}, ${clock(time)}`)
})

test("the date is in the language of the app", () => {
  const time = "2026-03-28T12:00:00+01:00"
  expect(getTimeText(time, now, "ru", t)).toBe(`28 мар., ${clock(time)}`)
})
