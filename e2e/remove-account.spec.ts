import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, snapshots, test } from "./app"

const [alice, bob] = [Keypair.random(), Keypair.random()]
const accounts = [
  { keypair: alice, name: "Alice" },
  { keypair: bob, name: "Bob" }
]
const card = (page: Page, name: string) => page.getByRole("button", { name })

test.beforeEach(({ horizon }) => {
  for (const { keypair } of accounts) horizon.addAccount({ id: keypair.publicKey(), balance: "100" })
})

/** Which accounts the cache has records of, after adding some */
function cachedAccounts(page: Page, add: string[] = []) {
  return page.evaluate(async accountIDs => {
    const open = indexedDB.open("sunce-cache", 1)
    await new Promise(resolve => (open.onsuccess = resolve))
    const writing = open.result.transaction(["snapshots", "transactions"], "readwrite")
    for (const accountID of accountIDs) {
      for (const type of ["account", "offers", "historyEnd"]) {
        writing.objectStore("snapshots").put({ type, accountID }, [type, accountID])
      }
      for (const token of ["01", "02"]) {
        writing.objectStore("transactions").put({ pagingToken: token }, [accountID, token])
      }
    }
    await new Promise(resolve => (writing.oncomplete = resolve))
    const read = async (store: string) => {
      const request = open.result
        .transaction(store)
        .objectStore(store)
        .getAllKeys()
      await new Promise(resolve => (request.onsuccess = resolve))
      return request.result as string[][]
    }
    const keys = [...(await read("snapshots")).map(key => key[1]), ...(await read("transactions")).map(key => key[0])]
    open.result.close()
    return keys.sort()
  }, add)
}

async function removeAlice(page: Page) {
  await page.evaluate(() => void (window.location.hash = "/account/1/settings/delete"))
  await page.getByRole("button", { name: "Remove", exact: true }).click()
  await page.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(card(page, "Bob")).toBeVisible()
  await expect(card(page, "Alice")).toHaveCount(0)
}

test("removing an account deletes its cached data, and only that", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await expect(card(page, "Alice")).toContainText("100.00 XLM")
  // The orders are only loaded once an account is open
  await expect.poll(() => snapshots(page)).toHaveLength(2)
  const ids = accounts.map(({ keypair }) => keypair.publicKey())
  expect(await cachedAccounts(page, ids)).toHaveLength(10)

  await removeAlice(page)
  await expect.poll(() => cachedAccounts(page)).toEqual(Array(5).fill(bob.publicKey()))
})

test("an account can be removed if its cached data cannot be deleted", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await expect(card(page, "Alice")).toContainText("100.00 XLM")
  await page.evaluate(() => {
    // It is open already, since the app has read the saved balances
    IDBDatabase.prototype.transaction = () => {
      throw Error("The database is broken")
    }
  })
  await removeAlice(page)
  await expect(page.getByText("The database is broken")).toBeVisible()
})

test("asks once to keep the storage", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await page.addInitScript(() => {
    Object.assign(window, { persistCalls: 0 })
    navigator.storage.persist = async () => Boolean(++(window as any).persistCalls)
  })
  await page.reload()
  await expect(card(page, "Alice")).toContainText("100.00 XLM")
  expect(await page.evaluate(() => (window as any).persistCalls)).toBe(1)
})

test("starts without navigator.storage", async ({ startApp }) => {
  const page = await startApp({ accounts })
  await page.addInitScript(() => Object.defineProperty(navigator, "storage", { value: undefined }))
  await page.reload()
  await expect(card(page, "Alice")).toContainText("100.00 XLM")
  expect(await page.evaluate(() => String(navigator.storage))).toBe("undefined")
})
