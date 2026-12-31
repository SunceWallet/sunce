let lastNativeInteractionTime = 0
let pluginQueue: Promise<unknown> = Promise.resolve()

export function refreshLastNativeInteractionTime() {
  lastNativeInteractionTime = Date.now()
}

/** Whether a `pause` or `resume` comes from something the app opened itself, so it must not lock */
export function hadRecentNativeInteraction() {
  return Date.now() - lastNativeInteractionTime <= 750
}

/** The plugin answers only one call at a time. On Android, each call replaces the callback of the one before. */
function enqueue<T>(callPlugin: () => Promise<T>): Promise<T> {
  const result = pluginQueue.then(callPlugin)
  pluginQueue = result.catch(() => undefined)
  return result
}

function openPrompt<T>(prompt: () => Promise<T>) {
  return enqueue(async () => {
    refreshLastNativeInteractionTime()
    const result = await prompt()
    // Not after a failure: Android also cancels the prompt if the user leaves the app, which has to lock then
    refreshLastNativeInteractionTime()
    return result
  })
}

const isIOS = () => device && device.platform === "iOS"

export function isBiometricAuthAvailable() {
  return enqueue(checkAvailability)
}

function checkAvailability() {
  return new Promise<BiometricAvailability>(resolve => {
    Fingerprint.isAvailable(
      () => {
        resolve({ available: true, enrolled: true })
      },
      error => {
        // code -106 means 'BIOMETRIC_NOT_ENROLLED' (cordova fingerprint plugin)
        // hence biometric auth is available but not currently set up
        if (error.code === -106) {
          resolve({ available: true, enrolled: false })
        } else if (error.code === -100) {
          // iOS sends -100 for a biometry lockout, but also if the phone has no passcode.
          // Only in a lockout the passcode still unlocks, so the app lock must stay on.
          Fingerprint.isAvailable(
            () => resolve({ available: true, enrolled: true }),
            () => resolve({ available: false, enrolled: false }),
            { allowBackup: true }
          )
        } else {
          resolve({ available: false, enrolled: false })
        }
      }
    )
  })
}

export function bioAuthenticate() {
  const title = "Unlock Sunce"
  // Android keeps options for later calls, so the PIN has to be allowed again after signing
  const options = isIOS() ? { title, description: "Unlock your Sunce Wallet" } : { title, disableBackup: false }
  return openPrompt(() => new Promise((resolve, reject) => Fingerprint.show(options, resolve, reject)))
}

function getSecretOptions({ title, cancel }: BiometricPromptTexts): FingerprintOptions {
  // Without these two, the PIN of the phone would be enough
  const options = { disableBackup: true, invalidateOnEnrollment: true }
  // No description on Android, as the app lock would show it from then on
  return isIOS() ? { ...options, description: title } : { ...options, title, cancelButtonTitle: cancel }
}

/** Replaces the one secret that the system keeps for the app. iOS does not ask for biometrics here */
export function storeBiometricSecret(secret: string, texts: BiometricPromptTexts) {
  const options = { ...getSecretOptions(texts), secret }
  return openPrompt(
    () => new Promise<unknown>((resolve, reject) => Fingerprint.registerBiometricSecret(options, resolve, reject))
  )
}

export function loadBiometricSecret(texts: BiometricPromptTexts) {
  const options = getSecretOptions(texts)
  return openPrompt(
    () => new Promise<unknown>((resolve, reject) => Fingerprint.loadBiometricSecret(options, resolve, reject))
  )
}
