import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"
import { FakeHorizonServers } from "./fake-horizon"

// The back button of Android sends Escape to what is on top, so these tests press it. Only the Android build has
// the component that does so

const alice = Keypair.random()
const bob = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]

const lists = [
  { name: "Saved Addresses", path: "/account/1/saved-addresses", add: "Add address" },
  { name: "Hidden Senders", path: "/account/1/hidden-senders", add: "Add Address" }
]

const dialogs = (page: Page) => page.getByRole("dialog")
const expectPath = (page: Page, path: string) => expect(page).toHaveURL((url) => url.hash === `#${path}`)

async function openAccount(horizon: FakeHorizonServers, startApp: () => Promise<Page>) {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addAccount({ id: bob.publicKey(), balance: "50" })
  const page = await startApp()
  await page.getByRole("button", { name: "Alice" }).click()
  return page
}

async function openList(page: Page, name: string) {
  await page.getByRole("button", { name: "Account menu" }).click()
  await page.getByRole("menuitem", { name }).click()
  await expect(dialogs(page)).toHaveCount(1)
}

for (const { name, path, add } of lists) {
  test(`${name}: back closes the editor, then the list`, async ({ horizon, startApp }) => {
    const page = await openAccount(horizon, () => startApp({ accounts }))
    await openList(page, name)
    await expectPath(page, path)
    await page.getByText(add).click()
    await expect(page.locator("input[name=address]")).toBeVisible()

    await page.keyboard.press("Escape")
    await expect(page.locator("input[name=address]")).toHaveCount(0)
    await expect(page.getByText(add)).toBeVisible()
    await expectPath(page, path)

    await page.keyboard.press("Escape")
    await expect(dialogs(page)).toHaveCount(0)
    await expectPath(page, "/account/1")
  })

  test(`${name}: stays open after a reload, and closes with the back button of the browser`, async ({
    horizon,
    startApp
  }) => {
    const page = await openAccount(horizon, () => startApp({ accounts }))
    await openList(page, name)
    await page.reload()
    await expect(page.getByText(add)).toBeVisible()

    await page.goBack()
    await expect(dialogs(page)).toHaveCount(0)
    await expectPath(page, "/account/1")
  })
}

test("back closes the address picker and the review of a payment, but not the payment", async ({
  horizon,
  startApp
}) => {
  const page = await openAccount(horizon, () => startApp({ accounts }))
  await page.getByRole("button", { name: "Send" }).click()
  await page.getByPlaceholder("GABCD").fill(bob.publicKey())
  await page.getByRole("button", { name: "Select" }).click()
  await page.getByRole("option", { name: "XLM" }).click()
  await page.getByPlaceholder("Amount").fill("7")

  await page.locator(".MuiInputAdornment-positionEnd > svg").first().click()
  await expect(page.getByText("Saved Addresses")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText("Saved Addresses")).toHaveCount(0)

  await page.getByRole("button", { name: "Send now" }).click()
  await expect(page.getByRole("button", { name: "Confirm" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0)

  await expect(page.getByPlaceholder("Amount")).toHaveValue("7")
  await expectPath(page, "/account/1/send")
})
