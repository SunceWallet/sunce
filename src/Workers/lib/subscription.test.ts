import { Subject } from "observable-fns"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ServiceID } from "../net-worker/errors"
import { subscribeToUpdatesAndPoll } from "./subscription"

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
