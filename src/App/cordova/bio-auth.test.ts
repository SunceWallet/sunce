import { afterEach, expect, test, vi } from "vitest"
import { isBiometricAuthAvailable } from "./bio-auth"

afterEach(() => vi.unstubAllGlobals())

// Answers like the plugin on iOS: `code` is the error for biometrics alone, `allowBackup` also accepts the passcode.
function stubPlugin(code: number | undefined, hasPasscode: boolean) {
  vi.stubGlobal("Fingerprint", {
    isAvailable(success: (type: string) => void, error: (error: any) => void, options?: { allowBackup?: boolean }) {
      if (code === undefined || (options?.allowBackup && hasPasscode)) {
        success("face")
      } else {
        error({ code })
      }
    }
  })
}

test.each([
  ["working biometrics", undefined, true, { available: true, enrolled: true }],
  ["a biometry lockout", -100, true, { available: true, enrolled: true }],
  ["no passcode", -100, false, { available: false, enrolled: false }],
  ["no biometrics or Face ID denied", -101, true, { available: false, enrolled: false }],
  ["nothing enrolled", -106, true, { available: true, enrolled: false }]
])("reports the availability with %s", async (_, code, hasPasscode, expected) => {
  stubPlugin(code, hasPasscode)
  expect(await isBiometricAuthAvailable()).toEqual(expected)
})
