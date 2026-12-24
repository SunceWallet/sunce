import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
const line = (page: Page) => page.locator("[data-status-line]")
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)

/** Everything the line says from now on, with the times, and every red message about the connection */
async function record(page: Page) {
  await page.evaluate(() => {
    const element = document.querySelector("[data-status-line]")!
    const shown = [{ at: performance.now(), text: element.textContent }]
    const toasts: string[] = []
    Object.assign(window, { shown, toasts })
    new MutationObserver(() => {
      const text = document.querySelector("[data-status-line]")?.textContent
      // Every change of the element, so a repeated text would be noticed
      shown.push({ at: performance.now(), text: text ?? null })
    }).observe(element, { characterData: true, childList: true, subtree: true })
    new MutationObserver(() => {
      const [toast] = document.body.innerText.match(/Stellar( testnet)? connection issue|Failed to fetch/) || []
      if (toast) toasts.push(toast)
    }).observe(document.body, { characterData: true, childList: true, subtree: true })
  })
  return () => page.evaluate(() => ({ shown: (window as any).shown, toasts: (window as any).toasts }))
}

for (const path of ["/", "/account/1"]) {
  test(`${path} shows how old the data is while the servers are down`, async ({ horizon, startApp }) => {
    test.setTimeout(60_000)
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    const page = await startApp({ accounts })
    // Timers that were started before would keep the real time
    await page.clock.install()
    await page.reload()
    await openPath(page, path)
    await expect(page.getByText(/^100\.00/).first()).toBeVisible()
    await expect(line(page)).toHaveText("")
    await expect(line(page)).toHaveRole("status")
    // A check that is still running would confirm the data after the clock has moved on
    await page.waitForTimeout(2000)
    const recorded = await record(page)

    horizon.setMode("all", "down")
    await page.clock.fastForward(5 * 60_000)
    await expect(line(page)).toHaveText(/^Not updated since \d+:\d\d/, { timeout: 15_000 })
    // More than one failed check
    await page.waitForTimeout(8000)
    horizon.setMode("all", "up")
    // Otherwise an account that is not open could wait up to a minute for its next check
    await page.evaluate(() => window.postMessage("app:resume", "*"))
    await expect(line(page)).toHaveText("", { timeout: 15_000 })

    const { shown, toasts } = await recorded()
    expect(shown.map(({ text }: any) => text)).toEqual([
      "",
      "Updating…",
      expect.stringMatching(/^Not updated since \d+:\d\d/),
      ""
    ])
    const durations = shown.slice(1).map(({ at }: any, index: number) => at - shown[index].at)
    expect(Math.min(...durations)).toBeGreaterThanOrEqual(300)
    expect(toasts).toEqual([])
  })
}

test("says that the device is offline", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  const page = await startApp({ accounts })
  await page.clock.install()
  await page.reload()
  await openPath(page, "/account/1")
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()

  // A check that is still running would confirm the data after the clock has moved on
  await page.waitForTimeout(2000)
  // This does not reach the worker, so it needs the servers to be down
  horizon.setMode("all", "down")
  await page.context().setOffline(true)
  await page.clock.fastForward(5 * 60_000)
  await expect(line(page)).toHaveText("Offline · updated 5 min ago")
  await page.clock.fastForward(2 * 60 * 60_000)
  await expect(line(page)).toHaveText("Offline · updated 2 h ago")

  horizon.setMode("all", "up")
  await page.context().setOffline(false)
  await page.evaluate(() => window.postMessage("app:resume", "*"))
  await expect(line(page)).toHaveText("", { timeout: 10_000 })
})

for (const path of ["/", "/account/1"]) {
  test(`${path} has a retry button and no spinner if nothing was loaded`, async ({ horizon, startApp }) => {
    test.setTimeout(60_000)
    horizon.addAccount({ id: alice.publicKey(), balance: "100" })
    horizon.setMode("all", "down")
    const page = await startApp({ accounts })
    await openPath(page, path)
    const retryButton = page.getByRole("button", { name: "Retry", exact: true })
    await expect(page.getByText("Nothing to show yet, as the servers cannot be reached.")).toBeVisible()
    await page.waitForTimeout(15_000)
    await expect(retryButton).toBeVisible()
    await expect(page.getByRole("progressbar")).toHaveCount(0)
    await expect(line(page)).toHaveText("Not updated yet")

    horizon.setMode("all", "up")
    await retryButton.click()
    await expect(page.getByText(/^100\.00/).first()).toBeVisible({ timeout: 2000 })
    await expect(line(page)).toHaveText("", { timeout: 10_000 })
  })
}
