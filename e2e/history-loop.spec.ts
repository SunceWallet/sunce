import { Keypair } from "@stellar/stellar-sdk"
import { expect, historyRows, scrollHistory, test } from "./app"

const alice = Keypair.random()
const accounts = [{ keypair: alice, name: "Alice" }]
/** Every attempt asks each server once, so counting those of one server counts the attempts */
const isHistoryRequest = ({ path, server }: { path: string; server: string }) =>
  server === "sdf" && path.endsWith("/transactions")
/** The live updates ask for newer ones, in ascending order */
const isOlderHistoryRequest = (request: { path: string; query: URLSearchParams; server: string }) =>
  isHistoryRequest(request) && request.query.get("order") === "desc"
const amounts = (count: number) => Array.from({ length: count }, (_, index) => ({ amount: String(index + 1) }))

test("failing servers are not asked for history again and again", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), amounts(5))

  const page = await startApp({ accounts })
  // The account cannot be opened before its balance is there
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("115.00 XLM")
  horizon.setMode("all", { status: 500 })
  const requestsBefore = horizon.requests.length
  await page.getByRole("button", { name: "Alice" }).click()

  // Each attempt asks for the latest ledger first, and gets no further
  const attempts = () => horizon.requests.slice(requestsBefore).filter(({ path, server }) => server === "sdf" && path === "/")
  await expect.poll(() => attempts().length).toBeGreaterThan(0)
  await page.waitForTimeout(10_000)
  // The error boundary tries again after 1, 2, 4 … s
  expect(attempts().length).toBeLessThanOrEqual(5)
  expect(horizon.requests.filter(isHistoryRequest)).toEqual([])
})

test("a failed request for older history is not repeated", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  // Hidden as dust, so the app looks for older ones
  horizon.addPayments(alice.publicKey(), Array.from({ length: 120 }, () => ({ amount: "0.001" })))

  const page = await startApp({ accounts })
  await expect(page.getByRole("button", { name: "Alice" })).toContainText("100.12")
  // The latency leaves the time to let only the first page and the orders succeed
  horizon.setLatency(1000)
  await page.getByRole("button", { name: "Alice" }).click()
  await expect.poll(() => horizon.requests.some(({ query }) => query.get("limit") === "50")).toBe(true)
  await expect.poll(() => horizon.requests.some(({ path }) => path.endsWith("/offers"))).toBe(true)
  horizon.setMode("all", { status: 500 })
  const requestsBefore = horizon.requests.length

  const olderRequests = () => horizon.requests.slice(requestsBefore).filter(isOlderHistoryRequest)
  await expect.poll(() => olderRequests().length).toBe(1)
  await page.waitForTimeout(10_000)
  expect(olderRequests().length).toBe(1)
  await expect(page.getByRole("button", { name: "Load more" })).toBeEnabled()
})

test("scrolling down adds rows, and the button does after it failed once", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), amounts(70))

  const page = await startApp({ accounts })
  await page.getByRole("button", { name: "Alice" }).click()
  const rows = historyRows(page)
  const loadMore = page.getByRole("button", { name: "Load more" })

  await expect(rows).toHaveCount(15)
  horizon.setMode("all", { status: 500 })
  // The first page of 50 is on the device
  for (const count of [30, 45, 50]) {
    await scrollHistory(page, count)
  }
  await loadMore.scrollIntoViewIfNeeded()
  // The error covers the button, and stays as long as the mouse is on it
  await expect(page.getByText("Server Error")).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(page.getByText("Server Error")).toHaveCount(0)
  await expect(rows).toHaveCount(50)

  // Staying in view is no reason to try again
  await expect(loadMore).toBeInViewport()
  const requestsBefore = horizon.requests.filter(isOlderHistoryRequest).length
  await page.waitForTimeout(5000)
  expect(horizon.requests.filter(isOlderHistoryRequest).length).toBe(requestsBefore)

  horizon.setMode("all", "up")
  await loadMore.click()
  await expect(rows).toHaveCount(65)
  await scrollHistory(page, 70)
  await expect(rows.last()).toHaveAccessibleName(/ 1\.00 XLM$/)
  await expect(loadMore).toHaveCount(0)
})

test("a tall window is filled without scrolling", async ({ horizon, startApp }) => {
  horizon.addAccount({ id: alice.publicKey(), balance: "100" })
  horizon.addPayments(alice.publicKey(), amounts(70))

  const page = await startApp({ accounts })
  await page.setViewportSize({ width: 1280, height: 3000 })
  await page.getByRole("button", { name: "Alice" }).click()
  const loadMore = page.getByRole("button", { name: "Load more" })

  await expect.poll(() => historyRows(page).count()).toBeGreaterThan(30)
  await expect(loadMore).toBeEnabled()
  await expect(loadMore).not.toBeInViewport()
  expect(await historyRows(page).count()).toBeLessThan(70)
})
