import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]

/** The paths of the app are in the hash, so this does not reload it */
const openPath = (page: Page, path: string) => page.evaluate(hash => void (window.location.hash = hash), path)
const actions = (page: Page) => page.getByRole("button", { name: /^(Send|Trade|Remove|Add asset)$/i })

async function openLumenDetails(page: Page) {
  // One after the other, as otherwise the dialogs overlap in the wrong order
  await openPath(page, "/account/1/balances")
  await expect(page.getByRole("button", { name: "Add Asset To Your Account" })).toBeVisible()
  await openPath(page, "/account/1/balances/XLM")
  await expect(page.getByRole("heading", { name: "Stellar Lumens (XLM)" })).toBeVisible()
}

test("XLM can be sent and traded from its details, but not removed", async ({ horizon, startApp }) => {
  // With one offer, and a trustline for it
  horizon.addAccount({ id: alice.publicKey(), balance: "100", offers: 1 })
  const page = await startApp({ accounts })
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.00 XLM")
  const selectors = page.getByRole("dialog").locator("[aria-haspopup=listbox]")

  await openLumenDetails(page)
  await expect(actions(page)).toHaveText(["Trade", "Send"])
  await actions(page).filter({ hasText: "Send" }).click()
  await expect(selectors).toHaveText([/XLM/])

  await openLumenDetails(page)
  await actions(page).filter({ hasText: "Trade" }).click()
  await expect(selectors).toHaveText([/XLM/, /Select/])

  // XLM stays on one side only. The last one is the unit of the price
  await page.getByRole("tab", { name: "Buy" }).click()
  await expect(selectors).toHaveText([/Select/, /XLM/, /XLM/])
})

test("XLM has no actions while the account is not funded", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await page.getByRole("button", { name: "Alice" }).click()
  await openLumenDetails(page)
  await expect(actions(page)).toHaveCount(0)
})
