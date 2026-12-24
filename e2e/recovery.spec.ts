import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]

const balance = (page: Page) => page.getByText("100.00 XLM")
const retryButton = (page: Page) => page.getByRole("button", { name: "Retry", exact: true })

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.setMode("all", "down")
})

test("the balance appears once the servers are back", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await expect(page.getByText("Failed to fetch").first()).toBeVisible()
  await expect(retryButton(page)).toBeVisible()

  horizon.setMode("all", "up")
  await expect(balance(page)).toBeVisible({ timeout: 10_000 })
})

test.describe("retries at once", () => {
  // By then the next automatic retry is at least 6 s away
  const waitForLongDelay = async (page: Page) => {
    await expect(retryButton(page)).toBeVisible()
    await page.waitForTimeout(9000)
    await expect(retryButton(page)).toBeVisible()
  }

  const triggers: Record<string, (page: Page) => Promise<unknown>> = {
    "on the online event": page => page.evaluate(() => window.dispatchEvent(new Event("online"))),
    "when the app resumes": page => page.evaluate(() => window.postMessage("app:resume", "*")),
    "when Retry is tapped": page => retryButton(page).click()
  }

  for (const [name, trigger] of Object.entries(triggers)) {
    test(name, async ({ horizon, startApp }) => {
      const page = await startApp({ accounts })
      await waitForLongDelay(page)

      horizon.setMode("all", "up")
      await page.waitForTimeout(500)
      await expect(balance(page)).toHaveCount(0)
      await trigger(page)
      await expect(balance(page)).toBeVisible({ timeout: 2000 })
      // The card is a button too, and must not have been tapped
      await expect(page.getByRole("button", { name: "Alice" })).toBeVisible()
    })
  }
})

test("a failing item makes at most 5 attempts in 10 s", async ({ horizon, startApp }) => {
  // Unlike "down", this lets the servers count
  horizon.setMode("all", { status: 500 })
  const page = await startApp({ accounts })
  await expect(retryButton(page)).toBeVisible()
  await page.waitForTimeout(10_000)

  // Every attempt asks each server once
  const isAttempt = ({ path, server }: { path: string; server: string }) =>
    server === "sdf" && path === `/accounts/${alice.publicKey()}`
  const attempts = horizon.requests.filter(isAttempt).length
  expect(attempts).toBeGreaterThan(1)
  expect(attempts).toBeLessThanOrEqual(5)
  // This error is long, and must not push the button off the card
  await retryButton(page).click({ trial: true })
})
