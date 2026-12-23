export async function isUpdateAvailable(): Promise<boolean> {
  const registration = await navigator.serviceWorker?.getRegistration()

  if (!registration) {
    return false
  }

  // Fails when offline, but an earlier visit might have left an update waiting.
  await registration.update().catch(() => undefined)

  const installing = registration.installing
  if (installing) {
    await new Promise<void>(resolve => installing.addEventListener("statechange", () => resolve(), { once: true }))
  }

  // Without an active worker this is the first installation, not an update.
  return Boolean(registration.active && registration.waiting)
}

export async function startUpdate(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration()
  const waiting = registration?.waiting

  if (waiting) {
    waiting.addEventListener("statechange", () => window.location.reload(), { once: true })
    waiting.postMessage({ type: "SKIP_WAITING" })
  } else {
    // Another tab has activated the update already.
    window.location.reload()
  }

  // Stay pending until the reload, so the UI does not ask the user to restart.
  return new Promise(() => undefined)
}
