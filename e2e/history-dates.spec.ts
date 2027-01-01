import { Page } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { expect, historyRows, test } from "./app"

const alice = Keypair.random()
const id = alice.publicKey()
const DAY = 24 * 60 * 60

/** The times and amounts of the payments, from top to bottom */
const list = (page: Page) =>
  historyRows(page).evaluateAll((rows) =>
    rows.map((row) => {
      const text = row.textContent!.replace(/\s/g, " ")
      const time = /(now|\d+ (min|h) ago|(Yesterday|[A-Z][a-z]{2} \d+(, \d{4})?), \d+:\d\d [AP]M)(?=-? ?[\d.]+ ?XLM$)/
      return `${text.match(time)?.[0]}: ${text.match(/([\d.]+) ?XLM$/)?.[1]}`
    })
  )

test("payments show a relative time today, and their day and time when they are older", async ({
  horizon,
  startApp
}) => {
  horizon.addAccount({ id, balance: "100" })
  horizon.addPayments(id, [{ amount: "1" }, { amount: "2" }])
  horizon.advanceTime(2 * DAY)
  horizon.addPayments(id, [{ amount: "3" }])
  horizon.advanceTime(DAY)
  horizon.addPayments(id, [{ amount: "4" }, { amount: "5" }])

  const page = await startApp({ accounts: [{ keypair: alice, name: "Alice" }] })
  const [oldest, , , , newest] = horizon.mainnet.transactions.slice(-5).map((tx) => new Date(tx.created_at))
  const now = newest.getTime() + 30_000
  const time = oldest.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ")
  const year = new Date(now).getFullYear() === oldest.getFullYear() ? undefined : "numeric"
  const date = oldest.toLocaleDateString("en-US", { day: "numeric", month: "short", year })
  await page.clock.setFixedTime(now)
  await page.getByRole("button", { name: "Alice" }).click()
  await expect(historyRows(page)).toHaveCount(5)

  const older = [`${date}, ${time}: 2.00`, `${date}, ${time}: 1.00`]
  expect(await list(page)).toEqual(["now: 5.00", "now: 4.00", `Yesterday, ${time}: 3.00`, ...older])

  await test.step("the times change at midnight, without opening the account again", async () => {
    await page.clock.setFixedTime(now + DAY * 1000)
    await expect.poll(async () => (await list(page))[0], { timeout: 40_000 }).toMatch(/^Yesterday, .*: 5\.00$/)
  })
})
