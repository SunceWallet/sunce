import { Observable, Subject } from "observable-fns"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ServiceID } from "../net-worker/errors"
import { createRefresher, subscribeToUpdatesAndPoll } from "./subscription"

const pollInterval = 60_000
// 0.5 + 1 + 2 + 4 + 8 s, and less than a poll interval
const allRetries = 20_000

let unsubscribe = () => undefined as void

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  unsubscribe()
  vi.useRealTimers()
})

async function setup(options?: { retryFetchOnNoUpdate: boolean }) {
  const updates = new Subject<string | null>()
  const fetchUpdate = vi.fn(async (): Promise<string | undefined> => "initial")
  const emitted: (string | null)[] = []
  let current: string | null = "initial"

  const subscription = subscribeToUpdatesAndPoll<string | null>(
    {
      applyUpdate: async update => (current = update),
      fetchUpdate,
      init: async () => current,
      shouldApplyUpdate: update => update !== current,
      subscribeToUpdates: () => updates
    },
    ServiceID.HorizonPublic,
    options
  ).subscribe(value => emitted.push(value))
  unsubscribe = () => subscription.unsubscribe()

  await vi.advanceTimersByTimeAsync(0)
  expect(emitted).toEqual(["initial"])
  emitted.length = 0

  return { emitted, fetchUpdate, updates }
}

test("a poll without a change makes one request", async () => {
  const { emitted, fetchUpdate } = await setup()

  await vi.advanceTimersByTimeAsync(pollInterval + allRetries)
  expect(fetchUpdate).toHaveBeenCalledTimes(1)
  expect(emitted).toEqual([])

  await vi.advanceTimersByTimeAsync(pollInterval)
  expect(fetchUpdate).toHaveBeenCalledTimes(2)
})

test("a poll emits a change", async () => {
  const { emitted, fetchUpdate } = await setup()
  fetchUpdate.mockResolvedValue("changed")

  await vi.advanceTimersByTimeAsync(pollInterval)
  expect(emitted).toEqual(["changed"])
})

test.each(["event", null])("a streamed update (%s) without a change is retried 5 times", async update => {
  const { emitted, fetchUpdate, updates } = await setup()

  updates.next(update)
  await vi.advanceTimersByTimeAsync(allRetries)
  expect(fetchUpdate).toHaveBeenCalledTimes(1 + 5)
  expect(emitted).toEqual([])
})

test("retrying stops once the change is there", async () => {
  const { emitted, fetchUpdate, updates } = await setup()
  fetchUpdate
    .mockResolvedValueOnce("initial")
    .mockResolvedValueOnce("initial")
    .mockResolvedValue("changed")

  updates.next("event")
  await vi.advanceTimersByTimeAsync(allRetries)
  expect(fetchUpdate).toHaveBeenCalledTimes(3)
  expect(emitted).toEqual(["changed"])
})

test("a streamed update is not retried if the subscription opts out", async () => {
  const { fetchUpdate, updates } = await setup({ retryFetchOnNoUpdate: false })

  updates.next("event")
  await vi.advanceTimersByTimeAsync(allRetries)
  expect(fetchUpdate).toHaveBeenCalledTimes(1)
})

describe("a failing setup", () => {
  const scope = new EventTarget()

  function setupFailing(implementation: Partial<Parameters<typeof subscribeToUpdatesAndPoll>[0]> = {}) {
    vi.stubGlobal("self", scope)
    vi.spyOn(Math, "random").mockReturnValue(0)
    const init = vi.fn(async (): Promise<string> => {
      throw Error("No server")
    })
    const fetchUpdate = vi.fn(async () => undefined)
    const emitted: unknown[] = []
    const subscription = subscribeToUpdatesAndPoll<any>(
      {
        applyUpdate: async update => update,
        fetchUpdate,
        init,
        shouldApplyUpdate: () => true,
        subscribeToUpdates: () => new Subject(),
        ...implementation
      },
      ServiceID.HorizonPublic
    ).subscribe(value => emitted.push(value))
    unsubscribe = () => subscription.unsubscribe()
    return { emitted, fetchUpdate, init }
  }

  afterEach(() => {
    unsubscribe()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test("is retried after 1, 2, 4 … 60 s", async () => {
    const { emitted, init } = setupFailing()
    await vi.advanceTimersByTimeAsync(0)
    let calls = 1

    for (const seconds of [1, 2, 4, 8, 16, 32, 60, 60]) {
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1)
      expect(init).toHaveBeenCalledTimes(calls)
      await vi.advanceTimersByTimeAsync(1)
      expect(init).toHaveBeenCalledTimes(++calls)
    }

    init.mockResolvedValue("loaded")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(emitted).toEqual(["loaded"])
  })

  test.each([
    ["online", () => new Event("online")],
    ["app:resume", () => new MessageEvent("message", { data: "app:resume" })]
  ])("is retried at once on %s, and only once", async (_, createEvent) => {
    const { emitted, init } = setupFailing()
    await vi.advanceTimersByTimeAsync(20_000)
    const calls = init.mock.calls.length

    init.mockResolvedValue("loaded")
    scope.dispatchEvent(createEvent())
    await vi.advanceTimersByTimeAsync(0)
    expect(emitted).toEqual(["loaded"])
    await vi.advanceTimersByTimeAsync(pollInterval * 2)
    expect(init).toHaveBeenCalledTimes(calls + 1)
  })

  test("is not retried after unsubscribing, and not polled either", async () => {
    const { fetchUpdate, init } = setupFailing()
    await vi.advanceTimersByTimeAsync(0)
    unsubscribe()
    scope.dispatchEvent(new Event("online"))
    await vi.advanceTimersByTimeAsync(pollInterval * 2)
    expect(init).toHaveBeenCalledTimes(1)
    expect(fetchUpdate).not.toHaveBeenCalled()
  })

  test("updates that end with an error are set up again", async () => {
    let attempts = 0
    const { emitted } = setupFailing({
      init: async () => `setup ${++attempts}`,
      subscribeToUpdates: () =>
        new Observable(observer => {
          if (attempts === 1) setTimeout(() => observer.error(Error("Broken")), 0)
        })
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(emitted).toEqual(["setup 1", "setup 2"])
  })
})

describe("a refresher", () => {
  const setupRefresher = () => {
    vi.spyOn(Math, "random").mockReturnValue(0)
    const refresh = vi.fn(async (): Promise<{ changed: boolean; ledger?: number }> => ({ changed: false, ledger: 5 }))
    const refresher = createRefresher(refresh)
    unsubscribe = refresher.stop
    return { refresh, refresher }
  }

  afterEach(() => vi.restoreAllMocks())

  test("refreshes once if the server knows the ledger, changed or not", async () => {
    const { refresh, refresher } = setupRefresher()
    refresher.request()
    await vi.advanceTimersByTimeAsync(allRetries)
    refresher.request({ ledger: 5 })
    await vi.advanceTimersByTimeAsync(allRetries)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  test("repeats it while the server is behind, 5 times at most", async () => {
    const { refresh, refresher } = setupRefresher()
    // Changed, but not by what happened in ledger 7
    refresh.mockResolvedValueOnce({ changed: true, ledger: 6 }).mockResolvedValueOnce({ changed: false, ledger: 7 })
    refresher.request({ ledger: 7 })
    await vi.advanceTimersByTimeAsync(allRetries)
    expect(refresh).toHaveBeenCalledTimes(2)

    refresher.request({ ledger: 8 })
    await vi.advanceTimersByTimeAsync(allRetries * 2)
    expect(refresh).toHaveBeenCalledTimes(2 + 1 + 5)

    // What it has given up is not required any more
    refresher.request()
    await vi.advanceTimersByTimeAsync(allRetries)
    expect(refresh).toHaveBeenCalledTimes(2 + 1 + 5 + 1)
  })

  test.each([[{ ledger: 7 }], [{ untilChanged: true }]])("waits for a change if the ledger is unknown: %j", async need => {
    const { refresh, refresher } = setupRefresher()
    refresh
      .mockResolvedValueOnce({ changed: false })
      .mockResolvedValueOnce({ changed: false })
      .mockResolvedValue({ changed: true })
    refresher.request(need)
    await vi.advanceTimersByTimeAsync(allRetries)
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  test("repeats it after an error until it succeeds", async () => {
    const { refresh, refresher } = setupRefresher()
    refresh.mockRejectedValue(Error("No server"))
    refresher.request()
    // After 1, 2, 4 … 60 s
    await vi.advanceTimersByTimeAsync(5 * pollInterval)
    expect(refresh).toHaveBeenCalledTimes(1 + 6 + 3)
    refresh.mockResolvedValue({ changed: true, ledger: 5 })
    await vi.advanceTimersByTimeAsync(5 * pollInterval)
    expect(refresh).toHaveBeenCalledTimes(1 + 6 + 3 + 1)
  })

  test("never refreshes twice at the same time, but again if something happened in the meantime", async () => {
    const { refresh, refresher } = setupRefresher()
    let running = 0
    refresh.mockImplementation(async () => {
      expect(++running).toBe(1)
      await new Promise(resolve => setTimeout(resolve, 1000))
      running--
      return { changed: true, ledger: 5 }
    })
    refresher.request()
    await vi.advanceTimersByTimeAsync(500)
    refresher.request()
    refresher.request()
    await vi.advanceTimersByTimeAsync(allRetries)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  test("does not wait if there is a new request, and stops", async () => {
    const { refresh, refresher } = setupRefresher()
    refresh.mockRejectedValue(Error("No server"))
    refresher.request()
    await vi.advanceTimersByTimeAsync(8000)
    expect(refresh).toHaveBeenCalledTimes(4)
    refresher.request()
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(5)
    refresher.stop()
    await vi.advanceTimersByTimeAsync(5 * pollInterval)
    expect(refresh).toHaveBeenCalledTimes(5)
  })
})
