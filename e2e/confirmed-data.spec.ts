import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()
const bob = Keypair.random()
const accounts = [
  { keypair: alice, name: "Alice" },
  { keypair: bob, name: "Bob" }
]
const reason = "The account data is not up to date. This is possible again once it has been updated."

/** The paths of the app are in the hash, so this does not reload it */
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)
/** Reloads, as timers that were started before would keep the real time */
async function controlClock(page: Page) {
  await page.clock.install()
  await page.reload()
}
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true })

test.beforeEach(({ horizon }) => {
  // With one offer, and a trustline for it
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  horizon.addAccount({ id: bob.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), [{ amount: "1" }])
})

test("nothing can be sent with unconfirmed data, and it can again once the servers are back", async ({
  horizon,
  startApp
}) => {
  test.setTimeout(90_000)
  const page = await startApp({ accounts })
  await controlClock(page)
  const [asset] = Object.keys(horizon.mainnet.latest.accounts.get(alice.publicKey())!.balances).filter(
    id => id !== "native"
  )
  const [code, issuer] = asset.split(":")

  const openAssetDetails = async () => {
    // One after the other, as otherwise the dialogs overlap in the wrong order
    await openPath(page, "/account/1/balances")
    await expect(page.getByRole("dialog").getByText(code).first()).toBeVisible()
    await openPath(page, `/account/1/balances/${issuer}:${code}`)
  }

  await button(page, /^Alice/).click()
  await expect(button(page, "Send")).toBeEnabled()
  // So that what they need is there later
  await openPath(page, "/account/1/trade/orders")
  await expect(button(page, "Cancel order")).toBeEnabled()
  await openPath(page, `/account/1/trade/sell/${issuer}:${code}`)
  await expect(button(page, "Place order")).toBeVisible()
  await openAssetDetails()
  await expect(button(page, "Trade")).toBeEnabled()
  await openPath(page, "/account/1/balances/manage")
  await expect(page.getByText("Add Custom Asset")).toBeVisible()
  // Its list asks for the issuer of each asset
  await expect.poll(() => Date.now() - horizon.requests.slice(-1)[0].at).toBeGreaterThan(1000)
  await openPath(page, "/account/1")

  horizon.setMode("all", "down")
  await page.clock.fastForward(2 * 60_000)

  const expectBlocked = async (name: string | RegExp) => {
    await expect(button(page, name)).toBeDisabled()
    await expect(button(page, name)).toHaveAccessibleDescription(reason)
  }

  await expectBlocked("Send")
  await expect(button(page, /^From .* 1\.00 XLM$/)).toBeVisible()
  await button(page, "Receive").click()
  await expect(page.getByRole("heading", { name: "Receive Funds" })).toBeVisible()

  await openPath(page, "/account/1/send")
  await expectBlocked("Send now")
  await openPath(page, `/account/1/trade/sell/${issuer}:${code}`)
  await expectBlocked("Place order")
  await openPath(page, "/account/1/trade/orders")
  await expectBlocked("Cancel order")
  await openPath(page, `/account/1/trade/swap/${issuer}:${code}`)
  await expectBlocked("Swap")
  await openPath(page, "/account/1/data-entries")
  await expectBlocked("Save changes")
  await openPath(page, "/account/1/settings/signers")
  await page.getByRole("button", { name: /^Collective signing/ }).click()
  await button(page, "Proceed").click()
  await expectBlocked("Apply changes")
  await openAssetDetails()
  await expectBlocked("Remove")
  await expectBlocked("Trade")
  await openPath(page, "/account/1/balances/manage")
  await page.getByText("Add Custom Asset").click()
  await expectBlocked("Trust Asset")
  await page.keyboard.press("Escape")
  await openPath(page, "/account/1/settings/delete")
  await page.getByRole("checkbox").first().click()
  await expectBlocked("Merge into")
  // Removing it from this device needs no transaction
  await page.getByRole("checkbox").first().click()
  await expect(button(page, "Remove")).toBeEnabled()

  await openPath(page, "/account/1")
  await expectBlocked("Send")
  horizon.setMode("all", "up")
  await expect(button(page, "Send")).toBeEnabled({ timeout: 10_000 })
})

test("the trade item of the menu is blocked, too", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await controlClock(page)
  await button(page, /^Alice/).click()
  await expect(button(page, "Send")).toBeEnabled()
  horizon.setMode("all", "down")
  await page.clock.fastForward(2 * 60_000)

  await page.getByRole("button").nth(2).click()
  const item = page.getByRole("menuitem", { name: "Trade" })
  await expect(item).toHaveAttribute("aria-disabled", "true")
  await expect(item).toHaveAccessibleDescription(reason)
  await expect(page.getByRole("menuitem", { name: "Account Settings" })).toBeEnabled()
})

test("resuming the app blocks sending until the next refresh", async ({ horizon, startApp }) => {
  const page = await startApp({ accounts })
  await button(page, /^Alice/).click()
  await expect(button(page, "Send")).toBeEnabled()

  horizon.setLatency(1000)
  await page.evaluate(() => window.postMessage("app:resume", "*"))
  await expect(button(page, "Send")).toBeDisabled({ timeout: 900 })
  await expect(button(page, "Send")).toBeEnabled({ timeout: 5000 })
})

test.describe("speed", () => {
  // About 0.4 s, but other browsers that start at the same time can slow it down. A slow app fails every time
  test.describe.configure({ retries: 2 })

  test("send is enabled within 1 s after the reply to the account request", async ({ horizon, startApp }) => {
    horizon.setLatency(300)
    const page = await startApp({ accounts })
    // Straight to the account, so that its first request is the one that counts
    await openPath(page, "/account/1")
    const isAccountRequest = ({ path }: { path: string }) => path === `/accounts/${alice.publicKey()}`
    // Not `toBeEnabled`, which looks only once a second after a while
    await page.locator("button:enabled", { hasText: "Send" }).waitFor()
    const repliedAt = horizon.requests.find(isAccountRequest)!.at + 300
    expect(Date.now() - repliedAt).toBeLessThan(1000)
  })
})
