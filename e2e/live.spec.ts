import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, test } from "./app"

// The fake servers can be wrong about Horizon. These tests only read from the real ones

const [sdf, lobstr] = ["https://horizon.stellar.org", "https://horizon.stellar.lobstr.co"]
/** The issuer of MTL. Any public account with 200 transactions since the cut-off of LOBSTR would do */
const accountID = "GACKTN5DAZGWXRWB2WLM6OPBDHAMT6SJNGLJZPQMEZBUR4JUGBX2UK7V"

async function getTransactions(server: string, query: Record<string, string>) {
  const response = await fetch(`${server}/accounts/${accountID}/transactions?${new URLSearchParams(query)}`)
  const body = await response.json()
  return { status: response.status, records: (body._embedded?.records || []) as { hash: string; paging_token: string }[] }
}

/** Newest first */
const savedHashes = (page: Page) =>
  page.evaluate(async () => {
    const open = indexedDB.open("sunce-cache")
    await new Promise(resolve => (open.onsuccess = resolve))
    const reading = open.result
      .transaction("transactions")
      .objectStore("transactions")
      .getAll()
    await new Promise(resolve => (reading.onsuccess = resolve))
    open.result.close()
    // Those without a transaction only filled an order
    const entries = reading.result as { transaction?: { hash: string } }[]
    return entries.flatMap(({ transaction }) => (transaction ? [transaction.hash] : [])).reverse()
  })

test("the app has the same 200 transactions as Horizon @live", async ({ startApp }) => {
  test.setTimeout(180_000)
  // The app only watches the account, as the key does not belong to it
  const keypair = Object.assign(Keypair.random(), { publicKey: () => accountID })
  const page = await startApp({ accounts: [{ keypair, name: "Public account" }], realHorizon: true })
  await page.getByRole("button", { name: "Public account" }).click()

  await expect(async () => {
    if ((await savedHashes(page)).length < 200) {
      await page.getByRole("button", { name: "Load more" }).click({ timeout: 1000 })
    }
    expect((await savedHashes(page)).length).toBeGreaterThanOrEqual(200)
  }).toPass({ intervals: [500], timeout: 150_000 })

  const hashes = await savedHashes(page)
  const { records } = await getTransactions(sdf, { limit: "200", order: "desc" })
  expect(records).toHaveLength(200)
  // A new one may have arrived in between
  const first = records.findIndex(({ hash }) => hash === hashes[0])
  expect(first).toBeGreaterThanOrEqual(0)
  const expected = records.slice(first).map(({ hash }) => hash)
  expect(hashes.slice(0, expected.length)).toEqual(expected)
  // eslint-disable-next-line no-console
  console.log(`${new Date().toISOString()}: the ${expected.length} newest transactions are the same`)
})

test("a server with short history answers as in spec 3.2 @live", async () => {
  const { history_elder_ledger: elder } = await (await fetch(lobstr)).json()
  const cutOff = String(BigInt(elder) * BigInt(2 ** 32))
  // The account has transactions before and after the cut-off
  const older = (await getTransactions(sdf, { cursor: cutOff, limit: "20", order: "desc" })).records
  expect(older).toHaveLength(20)
  const cursor = older[19].paging_token
  const oldest = (await getTransactions(lobstr, { cursor: cutOff, limit: "1", order: "asc" })).records[0].paging_token

  const requests = {
    "newer than an old cursor": { cursor, limit: "5", order: "asc" },
    "older than an old cursor": { cursor, limit: "5", order: "desc" },
    "older than its oldest record": { cursor: oldest, limit: "5", order: "desc" }
  }
  const answers: Record<string, unknown> = {}
  for (const [name, query] of Object.entries(requests)) {
    const [short, full] = [await getTransactions(lobstr, query), await getTransactions(sdf, query)]
    answers[name] = [short.status, short.records.length, full.status, full.records.length]
    if (name === "newer than an old cursor") {
      // It skips what it does not have, without saying so
      expect(short.records[0].paging_token).toBe(oldest)
      expect(full.records[0].hash).toBe(older[18].hash)
    }
  }
  // eslint-disable-next-line no-console
  console.log(`${new Date().toISOString()}: status and records of LOBSTR, then SDF: ${JSON.stringify(answers)}`)
  expect(answers).toEqual({
    "newer than an old cursor": [200, 5, 200, 5],
    "older than an old cursor": [410, 0, 200, 5],
    "older than its oldest record": [200, 0, 200, 5]
  })
})
