export interface Page<T> {
  items: T[]
  moreAvailable: boolean
}

/** Fetches pages until enough items pass the filter or there are no more. Rejects as soon as a request fails */
export async function fetchUntil<T>(count: number, fetchPage: () => Promise<Page<T>>, filter: (items: T[]) => T[]) {
  let found = 0

  while (found < count) {
    const { items, moreAvailable } = await fetchPage()
    found += filter(items).length

    // Without new items the next request would be the same as this one
    if (!moreAvailable || items.length === 0) return
  }
}
