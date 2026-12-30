import { expect, test } from "vitest"
import { Messages } from "~shared/ipc"
import { handleMessageEvent } from "./ipc"
import { getCurrentSettings } from "./storage"

let failure: string | undefined
const storage: any = {
  set: (resolve: () => void, reject: (error: any) => void) => (failure ? reject(failure) : resolve())
}
const contentWindow: any = { postMessage: () => undefined }

const saveSettings = (settings: Partial<Platform.SettingsData>) =>
  handleMessageEvent(
    Messages.StoreSettings,
    { callID: 1, args: [settings] } as any,
    contentWindow,
    storage,
    undefined as any
  )

test("applies saved settings at once, but not if saving fails", async () => {
  await saveSettings({ biometricLock: true })
  expect(getCurrentSettings()?.biometricLock).toBe(true)

  failure = "write failed"
  await saveSettings({ biometricLock: false })
  expect(getCurrentSettings()?.biometricLock).toBe(true)

  failure = undefined
  await saveSettings({ biometricLock: false })
  expect(getCurrentSettings()?.biometricLock).toBe(false)
})
