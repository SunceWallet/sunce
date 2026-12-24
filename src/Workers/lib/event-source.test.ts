import { afterEach, beforeEach, expect, test, vi } from "vitest"

const cursor = "4294967296000-1" // ledger 1000
const allDelays = 2500 // the first two, 1 and 2 s, less than with their jitter

class FakeEventSource {
  static all: FakeEventSource[] = []
  closed = false
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void

  constructor(readonly url: string) {
    FakeEventSource.all.push(this)
  }
  close() {
    this.closed = true
  }
}
const streams = FakeEventSource.all
const urls = () => streams.map(({ url }) => url)
const latest = () => streams[streams.length - 1]
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

const scope = new EventTarget()
const elderLedgers: Record<string, number> = {}
let close = () => undefined as void

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetModules()
  streams.length = 0
  Object.assign(elderLedgers, { "one.test": 1, "two.test": 1 })
  vi.stubGlobal("self", scope)
  vi.stubGlobal("EventSource", FakeEventSource)
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json({
      history_elder_ledger: elderLedgers[new URL(url).host],
      history_latest_ledger: 2000,
      history_latest_ledger_closed_at: "2026-01-01T00:00:00Z"
    })
  )
})
afterEach(() => {
  close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function start({ configured = true, getCursor }: { configured?: boolean; getCursor?: () => string } = {}) {
  const { horizonClient } = await import("./horizon-client")
  const { createReconnectingSSE } = await import("./event-source")
  const configure = () => horizonClient.configure({ mainnet: ["https://one.test", "https://two.test"], testnet: [] })
  const messages: string[] = []

  if (configured) configure()
  close = createReconnectingSSE(
    { testnet: false, createURL: server => `${server}/stream?${getCursor?.() || ""}`, getCursor },
    {
      onMessage: ({ data }) => messages.push(data),
      onUnexpectedError: error => {
        throw error
      }
    }
  )
  await wait(0)
  return { configure, messages }
}

test("reconnects at once to the same server after a normal close", async () => {
  const { messages } = await start()
  for (let i = 1; i <= 5; i++) {
    expect(urls()).toEqual(Array(i).fill("https://one.test/stream?"))
    latest().onopen!()
    await wait(10_000)
    latest().onmessage!({ data: String(i) })
    latest().onerror!()
    await wait(0)
  }
  expect(messages).toEqual(["1", "2", "3", "4", "5"])
  expect(streams.filter(({ closed }) => !closed)).toEqual([latest()])
})

test("waits longer each time when a server closes at once", async () => {
  vi.spyOn(Math, "random").mockReturnValue(0)
  await start()
  for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
    const count = streams.length
    latest().onopen!()
    latest().onerror!()
    await wait(seconds * 1000 - 1)
    expect(streams).toHaveLength(count)
    await wait(1)
    expect(streams).toHaveLength(count + 1)
  }
  expect(new Set(urls()).size).toBe(1)
})

test("changes the server after two connections in a row that never opened", async () => {
  await start()
  latest().onerror!()
  await wait(allDelays)
  expect(urls()).toEqual(["https://one.test/stream?", "https://one.test/stream?"])
  latest().onerror!()
  await wait(allDelays)
  expect(latest().url).toBe("https://two.test/stream?")
})

test("one failed connection between working ones does not change the server", async () => {
  await start()
  for (let i = 0; i < 3; i++) {
    latest().onerror!()
    await wait(allDelays)
    latest().onopen!()
    await wait(10_000)
    latest().onerror!()
    await wait(0)
  }
  expect(new Set(urls())).toEqual(new Set(["https://one.test/stream?"]))
})

test("changes the server if connections hang", async () => {
  await start()
  await wait(5000 + allDelays + 5000 + allDelays)
  expect(urls()).toEqual(["https://one.test/stream?", "https://one.test/stream?", "https://two.test/stream?"])
})

test("reconnects a stream that went silent, but not one with messages", async () => {
  await start()
  latest().onopen!()
  await wait(14_000)
  latest().onmessage!({ data: "" })
  await wait(14_000)
  expect(streams).toHaveLength(1)
  await wait(1001)
  expect(streams).toHaveLength(2)
  expect(streams[0].closed).toBe(true)
})

test("continues from the last cursor, on a server that has this history", async () => {
  elderLedgers["two.test"] = 1001
  let current = ""
  await start({ getCursor: () => current })
  current = cursor
  latest().onopen!()
  await wait(10_000)
  latest().onerror!()
  await wait(0)
  expect(latest().url).toBe(`https://one.test/stream?${cursor}`)

  // The other server does not reach back far enough, so this one stays the only choice
  for (let i = 0; i < 2; i++) {
    latest().onerror!()
    await wait(allDelays)
  }
  expect(new Set(urls().slice(1))).toEqual(new Set([`https://one.test/stream?${cursor}`]))
})

test("closing while a server is picked opens nothing", async () => {
  const { configure } = await start({ configured: false })
  close()
  configure()
  await wait(60_000)
  expect(streams).toEqual([])
})

test("closing while waiting to reconnect opens nothing", async () => {
  await start()
  latest().onerror!()
  close()
  await wait(60_000)
  expect(streams).toHaveLength(1)
})

test.each([
  ["offline", "online", (type: string) => new Event(type)],
  ["app:pause", "app:resume", (data: string) => new MessageEvent("message", { data })]
])("closes on %s, and reconnects at once on %s", async (pause, resume, createEvent) => {
  await start()
  scope.dispatchEvent(createEvent(pause))
  expect(latest().closed).toBe(true)
  await wait(60_000)
  expect(streams).toHaveLength(1)
  scope.dispatchEvent(createEvent(resume))
  await wait(0)
  expect(streams).toHaveLength(2)
})
