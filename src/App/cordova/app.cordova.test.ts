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

let prompts: { accept(secret?: string): void; reject(error: any): void }[]

const isLocked = () => contentWindow.postMessage.mock.lastCall![0] === Messages.ShowSplashScreen

beforeEach(async () => {
  vi.resetModules()
  prompts = []
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.stubGlobal("cordova", {})
  vi.stubGlobal("device", { platform: "Android" })
  vi.stubGlobal("navigator", { splashscreen: { hide: () => undefined } })
  const openPrompt = (_: any, accept: () => void, reject: (error: any) => void) => prompts.push({ accept, reject })
  vi.stubGlobal("Fingerprint", {
    isAvailable: (success: () => void) => success(),
    loadBiometricSecret: openPrompt,
    show: openPrompt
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
  vi.useRealTimers()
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

// Android pauses the app while a prompt is open. It cancels the prompt if the user leaves the app.
test.each([
  ["stays open after a passed check", true],
  ["locks after a canceled check", false]
])("%s for signing", async (_, passes) => {
  vi.useFakeTimers({ toFake: ["Date"] })
  prompts[0].accept()
  await tick()
  vi.advanceTimersByTime(10000)

  const { loadBiometricSecret } = await import("./bio-auth")
  const check = loadBiometricSecret({ title: "Sign", cancel: "Cancel" }).catch(() => undefined)
  await tick()
  listeners.pause()
  expect(isLocked()).toBe(false)

  vi.advanceTimersByTime(10000)
  if (passes) prompts[1].accept("secret")
  else prompts[1].reject({ code: -108 })
  await check
  listeners.resume()
  await tick()
  expect(isLocked()).toBe(!passes)
  expect(prompts).toHaveLength(passes ? 2 : 3)
})
