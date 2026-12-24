import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

const [alice, bob] = [Keypair.random(), Keypair.random()]
const shared = Keypair.random().publicKey()
// Another character at the end breaks the checksum, but it still looks like a public key
const mistyped = shared.slice(0, -1) + (shared.endsWith("A") ? "B" : "A")

const importButton = (page: Page) => page.getByRole("button", { name: "Import Account" }).last()
const coSignerSwitch = (page: Page) => page.getByRole("checkbox").first()
const sharedKeyField = (page: Page) => page.getByPlaceholder("GABCDEFGH…")
const savedKeys = (page: Page) =>
  page.evaluate(() =>
    Object.values(JSON.parse(localStorage.getItem("sunce:keys")!)).map((key: any) => key.public || key)
  )

test.beforeEach(({ horizon }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addAccount({ id: bob.publicKey(), balance: "50" })
  horizon.addAccount({ id: shared, balance: "70", signers: [bob.publicKey()] })
})

async function openImport(page: Page) {
  await expect(page.getByRole("button", { name: "Alice" })).toBeVisible()
  await page.evaluate(() => void (window.location.hash = "/account/import/mainnet"))
  await page.getByPlaceholder("SABCDEFGH…").fill(bob.secret())
  await page.getByPlaceholder("Enter a password").fill("secret")
  await page.getByPlaceholder("Repeat your password").fill("secret")
}

const accountCards = (page: Page, name: string) => page.getByRole("button", { name })

test("a mistyped key of the shared account is rejected", async ({ startApp }) => {
  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await openImport(page)
  await coSignerSwitch(page).click()

  for (const key of ["", mistyped]) {
    await sharedKeyField(page).fill(key)
    await importButton(page).click()
    await expect(page.getByText("Invalid Stellar public key.").first()).toBeVisible()
  }
  expect(await savedKeys(page)).toHaveLength(1)

  await sharedKeyField(page).fill(shared)
  await importButton(page).click()
  await expect(page).toHaveURL(/#\/account\/2$/)
  expect(await savedKeys(page)).toMatchObject([{ name: "Alice" }, { cosignerOf: shared }])
})

test("a mistyped key does not matter once the co-signer option is off again", async ({ startApp }) => {
  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await openImport(page)
  await coSignerSwitch(page).click()
  await sharedKeyField(page).fill(mistyped)
  await coSignerSwitch(page).click()
  await importButton(page).click()

  await expect(page).toHaveURL(/#\/account\/2$/)
  expect((await savedKeys(page))[1].cosignerOf).toBeUndefined()
})

test("joining a shared account checks its key as well", async ({ startApp }) => {
  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await expect(accountCards(page, "Alice")).toBeVisible()
  await page.evaluate(() => void (window.location.hash = "/account/join/mainnet"))
  await sharedKeyField(page).fill(mistyped)
  await page.getByPlaceholder("Enter a password").fill("secret")
  await page.getByPlaceholder("Repeat your password").fill("secret")
  await page.getByRole("button", { name: "Add Account" }).click()

  await expect(page.getByText("Invalid Stellar public key.").first()).toBeVisible()
  expect(await savedKeys(page)).toHaveLength(1)
})

test("importing twice in a row adds one account", async ({ startApp }) => {
  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  await openImport(page)
  await importButton(page).evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })

  await expect(page).toHaveURL(/#\/account\/2$/)
  await page.evaluate(() => void (window.location.hash = "/"))
  await expect(accountCards(page, "Alice")).toHaveCount(1)
  await expect(accountCards(page, "50.00 XLM")).toHaveCount(1)
})

test("an account that was added with a mistyped key can be removed", async ({ startApp }) => {
  const page = await startApp({
    accounts: [
      { keypair: alice, name: "Alice" },
      { keypair: bob, name: "Bob", cosignerOf: mistyped }
    ]
  })
  await expect(accountCards(page, "Alice")).toContainText("100.00 XLM")
  await accountCards(page, "Bob").click()
  await page.evaluate(() => void (window.location.hash = "/account/2/settings/delete"))
  await page.getByRole("button", { name: "Remove", exact: true }).click()
  await page.getByRole("button", { name: "Confirm", exact: true }).click()

  await expect(accountCards(page, "Alice")).toBeVisible()
  await expect(accountCards(page, "Bob")).toHaveCount(0)
})
