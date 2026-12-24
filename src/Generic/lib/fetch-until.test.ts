import { expect, test, vi } from "vitest"
import { fetchUntil, Page } from "./fetch-until"

const isEven = (items: number[]) => items.filter(item => item % 2 === 0)

function createPages(...pages: Page<number>[]) {
  const fetchPage = vi.fn(async (): Promise<Page<number>> => {
    throw Error("Requested more pages than expected")
  })
  pages.forEach(page => fetchPage.mockResolvedValueOnce(page))
  return fetchPage
}

test("stops once enough items pass the filter", async () => {
  const fetchPage = createPages({ items: [1, 2, 3], moreAvailable: true }, { items: [4, 5, 6], moreAvailable: true })
  await fetchUntil(3, fetchPage, isEven)
  expect(fetchPage).toHaveBeenCalledTimes(2)
})

test("requests nothing if there are enough items already", async () => {
  const fetchPage = createPages()
  await fetchUntil(0, fetchPage, isEven)
  expect(fetchPage).toHaveBeenCalledTimes(0)
})

test("stops at the end of history with too few items", async () => {
  const fetchPage = createPages({ items: [1, 2, 3], moreAvailable: true }, { items: [5], moreAvailable: false })
  await fetchUntil(3, fetchPage, isEven)
  expect(fetchPage).toHaveBeenCalledTimes(2)
})

test("stops at an empty page, even if it claims that there is more", async () => {
  const fetchPage = createPages({ items: [], moreAvailable: true })
  await fetchUntil(3, fetchPage, isEven)
  expect(fetchPage).toHaveBeenCalledTimes(1)
})

test("stops and rejects if a request fails", async () => {
  const fetchPage = createPages({ items: [1, 2, 3], moreAvailable: true })
  fetchPage.mockRejectedValueOnce(Error("Server is down"))
  await expect(fetchUntil(3, fetchPage, isEven)).rejects.toThrow("Server is down")
  expect(fetchPage).toHaveBeenCalledTimes(2)
})
