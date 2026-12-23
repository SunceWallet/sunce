import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { isUpdateAvailable, startUpdate } from "./web-updater"

const reload = vi.fn()
let registration: any

function createWorker() {
  return Object.assign(new EventTarget(), { postMessage: vi.fn() })
}

beforeEach(() => {
  reload.mockReset()
  registration = { active: createWorker(), installing: null, waiting: null, update: vi.fn(async () => undefined) }
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration } })
  vi.stubGlobal("window", { location: { reload } })
})

afterEach(() => vi.unstubAllGlobals())

test("reports no update without service worker support, registration or new version", async () => {
  expect(await isUpdateAvailable()).toBe(false)

  registration = undefined
  expect(await isUpdateAvailable()).toBe(false)

  vi.stubGlobal("navigator", {})
  expect(await isUpdateAvailable()).toBe(false)
})

test("reports an update once the new version is installed", async () => {
  const worker = createWorker()
  registration.update = async () => {
    registration.installing = worker
    setTimeout(() => {
      registration.installing = null
      registration.waiting = worker
      worker.dispatchEvent(new Event("statechange"))
    })
  }

  expect(await isUpdateAvailable()).toBe(true)
})

test("does not report the first installation as an update", async () => {
  registration.active = null
  registration.waiting = createWorker()

  expect(await isUpdateAvailable()).toBe(false)
})

test("reports an already waiting update when offline", async () => {
  registration.waiting = createWorker()
  registration.update = () => Promise.reject(new TypeError("Failed to fetch"))

  expect(await isUpdateAvailable()).toBe(true)
})

test("activates the waiting version, then reloads", async () => {
  const worker = (registration.waiting = createWorker())
  startUpdate()

  await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" }))
  expect(reload).not.toHaveBeenCalled()

  worker.dispatchEvent(new Event("statechange"))
  expect(reload).toHaveBeenCalledTimes(1)
})

test("just reloads if another tab activated the update", async () => {
  startUpdate()
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
})
