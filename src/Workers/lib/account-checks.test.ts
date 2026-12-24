import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { AccountCheck, AccountEvent, createAccountChecks } from "./account-checks"

const MINUTE = 60_000
const token = (ledger: number, index = 1) => `${BigInt(ledger) * BigInt(2 ** 32)}-${index}`
const effect = (ledger: number, index = 1, type = "account_credited"): any => ({
  paging_token: token(ledger, index),
  type
})

interface FakeStream {
  accountID: string
  closed: boolean
  handlers: Parameters<Parameters<typeof createAccountChecks>[0]["openStream"]>[2]
}

let scope: EventTarget
let checks: ReturnType<typeof createAccountChecks>
/** Effects per account. Missing accounts have no entry, `null` stands for effects that all servers have removed */
let network: Record<string, any[] | null>
let requests: { accountID: string; at: number; cursor?: string }[]
let streams: FakeStream[]
let error: Error | undefined
const onConnectionError = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, "random").mockReturnValue(0)
  scope = new EventTarget()
  vi.stubGlobal("self", scope)
  vi.stubGlobal("navigator", { onLine: true })
  network = {}
  requests = []
  streams = []
  error = undefined
  onConnectionError.mockReset()

  checks = createAccountChecks({
    async accountExists(testnet, accountID) {
      if (error) throw error
      return accountID in network
    },
    async fetchEffects(testnet, accountID, cursor) {
      requests.push({ accountID, at: Date.now(), cursor })
      if (error) throw error
      const effects = network[accountID]
      if (!effects) return null
      return cursor
        ? effects.slice(effects.findIndex(({ paging_token }) => paging_token === cursor) + 1)
        : effects.slice(-1)
    },
    onConnectionError,
    openStream(testnet, accountID, handlers) {
      const stream = { accountID, closed: false, handlers }
      streams.push(stream)
      return () => void (stream.closed = true)
    }
  })
})

afterEach(() => {
  checks.reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function watch(accountID: string) {
  const events: AccountEvent[] = []
  checks.watch(false, accountID).subscribe(event => events.push(event))
  return events
}
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const openStreams = () => streams.filter(({ closed }) => !closed).map(({ accountID }) => accountID)

test("every account is checked once a minute, spread out", async () => {
  const ids = Array.from({ length: 10 }, (_, index) => `G${index}`)
  ids.forEach(id => (network[id] = [effect(1)]))
  ids.forEach(watch)
  await settle(MINUTE)
  requests.length = 0
  const start = Date.now()
  await settle(MINUTE)

  expect(requests.map(({ accountID }) => accountID).sort()).toEqual(ids)
  const times = requests.map(({ at }) => at - start).sort((a, b) => a - b)
  const gaps = times.map((time, index) => (times[index + 1] ?? times[0] + MINUTE) - time)
  // 6 s each would be perfect
  expect(Math.max(...gaps)).toBeLessThan(12_000)

  await settle(9 * MINUTE)
  expect(requests).toHaveLength(100)
})

test("several watchers of an account share its checks", async () => {
  network.GA = [effect(1)]
  const first = watch("GA")
  await settle()
  const second = watch("GA")
  await settle(MINUTE)
  expect(requests).toHaveLength(2)
  expect(first).toHaveLength(1)
  // It must not wait for the next change
  expect(second).toEqual([{ type: "refresh" }])
})

test("announces the latest effect at first, then only new ones, each once", async () => {
  network.GA = [effect(1), effect(2)]
  const events = watch("GA")
  await settle()
  expect(events).toEqual([{ type: "effects", effects: [effect(2)], ledger: 2 }])

  await settle(3 * MINUTE)
  expect(events).toHaveLength(1)

  network.GA.push(effect(10, 1), effect(10, 2), effect(10, 10))
  await settle(3 * MINUTE)
  expect(events.slice(1)).toEqual([
    { type: "effects", effects: [effect(10, 1), effect(10, 2), effect(10, 10)], ledger: 10 }
  ])
})

test("a server that is behind announces nothing", async () => {
  network.GA = [effect(9), effect(10)]
  const events = watch("GA")
  await settle()
  network.GA = [effect(9)]
  await settle(2 * MINUTE)
  network.GA = [effect(9), effect(10)]
  await settle(2 * MINUTE)
  expect(events).toHaveLength(1)
})

test("only the visible account is refreshed every 10 minutes", async () => {
  network.GA = [effect(1)]
  network.GB = [effect(1)]
  checks.setVisible(false, "GA")
  const visible = watch("GA")
  const hidden = watch("GB")
  await settle(9 * MINUTE)
  expect(visible).toHaveLength(1)
  await settle(2 * MINUTE)
  expect(visible.slice(1)).toEqual([{ type: "refresh" }])
  await settle(10 * MINUTE)
  expect(visible).toHaveLength(3)
  expect(hidden).toHaveLength(1)
})

test("only the visible account has a stream, and is refreshed when it becomes visible", async () => {
  network.GA = [effect(1)]
  network.GB = [effect(1)]
  const a = watch("GA")
  const b = watch("GB")
  await settle()
  expect(streams).toEqual([])

  checks.setVisible(false, "GA")
  expect(openStreams()).toEqual(["GA"])
  expect(a.slice(1)).toEqual([{ type: "refresh" }])
  expect(b).toHaveLength(1)

  checks.setVisible(false, null)
  checks.setVisible(false, "GB")
  expect(openStreams()).toEqual(["GB"])
  await settle(MINUTE)
  expect(streams).toHaveLength(2)

  checks.setVisible(false, null)
  expect(openStreams()).toEqual([])
})

test("effects from the stream are announced together, and not again by the next check", async () => {
  network.GA = [effect(1)]
  checks.setVisible(false, "GA")
  const events = watch("GA")
  await settle()
  const { getCursor, onEffect } = streams[0].handlers
  expect(getCursor()).toBe(token(1))

  network.GA.push(effect(2, 1), effect(2, 2))
  onEffect(effect(2, 1))
  onEffect(effect(2, 2))
  // Where a new connection has to continue
  expect(getCursor()).toBe(token(2, 2))
  await settle(100)
  expect(events.slice(1)).toEqual([{ type: "effects", effects: [effect(2, 1), effect(2, 2)], ledger: 2 }])
  expect(getCursor()).toBe(token(2, 2))
  await settle(2 * MINUTE)
  expect(events).toHaveLength(2)
  expect(streams).toHaveLength(1)
})

test("the stream ends when the account is removed, and a broken one is replaced", async () => {
  network.GA = [effect(1)]
  checks.setVisible(false, "GA")
  watch("GA")
  await settle()
  streams[0].handlers.onError(Error("Broken"))
  expect(openStreams()).toEqual([])
  await settle(MINUTE)
  expect(openStreams()).toEqual(["GA"])

  streams[1].handlers.onEffect(effect(2, 1, "account_removed"))
  await settle(100)
  expect(openStreams()).toEqual([])
})

test("an account that does not exist is noticed, sooner if it is visible", async () => {
  checks.setVisible(false, "GA")
  const visible = watch("GA")
  const hidden = watch("GB")
  await settle(2 * MINUTE)
  // Once, as the UI may show what was saved before the account was removed
  expect([visible, hidden, streams]).toEqual([[{ type: "refresh" }], [{ type: "refresh" }], []])

  network.GA = [effect(5, 1, "account_created")]
  network.GB = [effect(5, 1, "account_created")]
  await settle(5000)
  expect(visible.slice(1)).toEqual([{ type: "effects", effects: network.GA, ledger: 5 }])
  expect(openStreams()).toEqual(["GA"])
  await settle(MINUTE)
  expect(hidden.slice(1)).toEqual([{ type: "effects", effects: network.GB, ledger: 5 }])
})

test("who watches a missing account later is told to look, too", async () => {
  watch("GA")
  await settle()
  const events = watch("GA")
  await settle()
  expect(events).toEqual([{ type: "refresh" }])
})

test("an account whose effects are gone counts as existing", async () => {
  network.GA = null
  checks.setVisible(false, "GA")
  const events = watch("GA")
  await settle()
  expect(events).toEqual([{ type: "refresh" }])
  // The servers would answer it with 404
  expect(streams).toEqual([])
  await settle(MINUTE)
  expect(requests.length).toBeLessThanOrEqual(3)

  network.GA = [effect(5)]
  await settle(MINUTE)
  expect(events[1]).toEqual({ type: "effects", effects: [effect(5)], ledger: 5 })
  expect(openStreams()).toEqual(["GA"])
})

test.each([
  ["online", () => new Event("online")],
  ["app:resume", () => new MessageEvent("message", { data: "app:resume" })]
])("on %s, all accounts are checked at once, but only the visible one is refreshed", async (_, createEvent) => {
  network.GA = [effect(1)]
  network.GB = [effect(1)]
  checks.setVisible(false, "GA")
  const visible = watch("GA")
  const hidden = watch("GB")
  await settle(MINUTE)
  requests.length = 0

  scope.dispatchEvent(createEvent())
  await settle()
  expect(visible.slice(1)).toEqual([{ type: "refresh" }])
  expect(hidden).toHaveLength(1)
  expect(requests.map(({ accountID }) => accountID)).toEqual(["GA", "GB"])
  const [{ at: checkedAt }] = requests

  // It replaces the next check, and they do not stay together
  await settle(MINUTE)
  expect(requests.filter(({ accountID }) => accountID === "GA")).toHaveLength(2)
  const [, next] = requests.filter(({ accountID }) => accountID === "GB")
  expect(next.at - checkedAt).toBeLessThan(MINUTE / 2)
})

test("the first check is retried after 1, 2, 4 … s, and at once when the device is online again", async () => {
  error = Error("No server")
  const events = watch("GA")
  await settle(7000)
  expect(requests.map(({ at }) => at - requests[0].at)).toEqual([0, 1000, 3000, 7000])
  // Not for every attempt
  expect(onConnectionError).toHaveBeenCalledTimes(1)

  error = undefined
  network.GA = [effect(1)]
  scope.dispatchEvent(new Event("online"))
  await settle()
  expect(events).toHaveLength(1)
})

test("a failed check changes nothing, and is repeated after 1, 2, 4 … s, or 4 s at most if visible", async () => {
  network.GA = [effect(1)]
  network.GB = [effect(1)]
  checks.setVisible(false, "GA")
  const events = watch("GA")
  watch("GB")
  const reported: AccountCheck[] = []
  checks.checks().subscribe(check => reported.push(check))
  await settle(MINUTE)
  expect(reported).toHaveLength(4)
  expect(reported[0]).toEqual({ testnet: false, accountID: "GA", checkedAt: expect.any(Number) })

  error = Error("No server")
  requests.length = 0
  await settle(2 * MINUTE)
  const gapsOf = (id: string) => {
    const times = requests.filter(({ accountID }) => accountID === id).map(({ at }) => at)
    return times.slice(1).map((time, index) => time - times[index])
  }
  expect(gapsOf("GA").slice(0, 5)).toEqual([1000, 2000, 4000, 4000, 4000])
  expect(gapsOf("GB").slice(0, 5)).toEqual([1000, 2000, 4000, 8000, 16_000])
  expect(reported).toHaveLength(4)
  expect(events).toHaveLength(1)
})

test("there are no checks while the device is offline", async () => {
  network.GA = [effect(1)]
  watch("GA")
  await settle()
  vi.stubGlobal("navigator", { onLine: false })
  await settle(5 * MINUTE)
  expect(requests).toHaveLength(1)
})

test("a refresh on request, but not several at once or during the first check", async () => {
  network.GA = [effect(1)]
  const events = watch("GA")
  checks.refresh(false, "GA")
  await settle(5000)
  expect(requests).toHaveLength(1)
  checks.refresh(false, "GA")
  checks.refresh(false, "GA")
  checks.refresh(false, "unknown")
  await settle()
  expect(events.slice(1)).toEqual([{ type: "refresh" }])
  expect(requests).toHaveLength(2)
})

test("nothing happens after a reset, also if a check was running", async () => {
  network.GA = [effect(1)]
  checks.setVisible(false, "GA")
  const events = watch("GA")
  checks.reset()
  await settle(5 * MINUTE)
  expect(events).toEqual([])
  expect(streams).toEqual([])
  expect(requests).toHaveLength(1)

  // The same account can be watched again, and is still the visible one
  const again = watch("GA")
  await settle()
  expect(again).toHaveLength(1)
  expect(openStreams()).toEqual(["GA"])
})
