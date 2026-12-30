export async function isBiometricAuthAvailable() {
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

export async function bioAuthenticate() {
  return new Promise((resolve, reject) => {
    Fingerprint.show(
      {
        title: "Unlock Sunce",
        description: device && device.platform === "iOS" ? "Unlock your Sunce Wallet" : undefined
      },
      resolve,
      reject
    )
  })
}
