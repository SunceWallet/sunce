// Starts the outer page of the mobile apps with a fake phone, as there is no DOM here.
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { Messages } from "~shared/ipc"

vi.mock("./storage", () => ({
  getCurrentSettings: () => ({ biometricLock: true }),
  initKeyStore: async () => ({}),
  initSecureStorage: async () => ({})
}))

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const contentWindow = { postMessage: vi.fn() }
const listeners: Record<string, (event?: any) => void> = {}
const addEventListener = (name: string, listener: () => void) => (listeners[name] = listener)

let prompts: { accept(): void; reject(error: any): void }[]

const isLocked = () => contentWindow.postMessage.mock.lastCall![0] === Messages.ShowSplashScreen

beforeEach(async () => {
  vi.resetModules()
  prompts = []
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.stubGlobal("cordova", {})
  vi.stubGlobal("device", { platform: "Android" })
  vi.stubGlobal("navigator", { splashscreen: { hide: () => undefined } })
  vi.stubGlobal("Fingerprint", {
    isAvailable: (success: () => void) => success(),
    show: (_: any, accept: () => void, reject: (error: any) => void) => prompts.push({ accept, reject })
  })
  vi.stubGlobal("document", { addEventListener, getElementById: () => ({ contentWindow }) })

  const onReady: ((event: any) => void)[] = []
  vi.stubGlobal("window", {
    addEventListener: (_: string, listener: (event: any) => void) => onReady.push(listener),
    removeEventListener: () => undefined
  })

  await import("./app.cordova")
  onReady[0]({ data: "app:ready" })
  listeners.deviceready()
  await tick()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test("asks again until the user is authenticated", async () => {
  prompts[0].reject({ code: -108 })
  await tick()
  expect(prompts).toHaveLength(2)
  expect(isLocked()).toBe(true)

  prompts[1].accept()
  await tick()
  expect(prompts).toHaveLength(2)
  expect(isLocked()).toBe(false)
})

test("opens if no biometrics are enrolled anymore", async () => {
  prompts[0].reject({ code: -106 })
  await tick()
  expect(prompts).toHaveLength(1)
  expect(isLocked()).toBe(false)
})
