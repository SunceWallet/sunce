import i18n from "i18next"
import { beforeAll, describe, expect, test } from "vitest"
import generic from "../../../i18n/locales/en/generic.json"
import { getOldestStatus, getStatusText } from "./data-status"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const now = new Date(2026, 0, 15, 14, 32).getTime()
const states = { confirmed: false, isOnline: true, isUpdating: false }
const textFor = (state: Partial<Parameters<typeof getStatusText>[0]>) =>
  getStatusText({ ...states, ...state }, now, i18n.t.bind(i18n))

beforeAll(() =>
  i18n.init({ lng: "en", interpolation: { escapeValue: false }, resources: { en: { translation: { generic } } } })
)

test("nothing while the data is confirmed, even if the device has just gone offline", () => {
  expect(textFor({ confirmed: true, lastChecked: now })).toBe("")
  expect(textFor({ confirmed: true, isOnline: false, lastChecked: now })).toBe("")
})

test("updating", () => {
  expect(textFor({ isUpdating: true })).toBe("Updating…")
  expect(textFor({ isUpdating: true, lastChecked: now - HOUR })).toBe("Updating…")
})

test("without any data", () => {
  expect(textFor({ isOnline: false, isUpdating: true })).toBe("Offline")
  expect(textFor({})).toBe("Not updated yet")
})

describe.each([
  ["30 s", 30_000, "less than a minute ago", /^2:32\sPM$|^14:3[12]$|^2:31\sPM$/],
  ["5 min", 5 * MINUTE, "5 min ago", /^2:27\sPM$|^14:27$/],
  ["3 h", 3 * HOUR, "3 h ago", /^11:32(\sAM)?$/],
  ["a day", 24 * HOUR, "1 day ago", /14.*2:32\sPM$|14.*14:32$/],
  ["2 days", 48 * HOUR, "2 days ago", /13.*2:32\sPM$|13.*14:32$/]
])("data from %s ago", (_, age, ageText, time) => {
  test("offline", () => {
    expect(textFor({ isOnline: false, lastChecked: now - age })).toBe(`Offline · updated ${ageText}`)
  })

  test("online, but without an answer", () => {
    const text = textFor({ lastChecked: now - age })
    expect(text).toMatch(/^Not updated since /)
    expect(text.replace("Not updated since ", "")).toMatch(time)
  })
})

test("several accounts are as old as the oldest one, and only confirmed together", () => {
  expect(
    getOldestStatus([
      { confirmed: true, lastChecked: 3 },
      { confirmed: false, lastChecked: 1 },
      { confirmed: false },
      { confirmed: true, lastChecked: 2 }
    ])
  ).toEqual({ confirmed: false, lastChecked: 1 })
  expect(getOldestStatus([{ confirmed: true, lastChecked: 3 }, { confirmed: true, lastChecked: 2 }])).toEqual({
    confirmed: true,
    lastChecked: 2
  })
  expect(getOldestStatus([{ confirmed: false }])).toEqual({ confirmed: false, lastChecked: undefined })
})
