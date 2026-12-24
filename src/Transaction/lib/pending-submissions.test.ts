import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { readPendingSubmissions, removePendingSubmission, savePendingSubmission } from "./pending-submissions"
import { PendingSubmission } from "./submission-outcome"

const key = "sunce:pending-submissions"
let storage: Map<string, string>

const createEntry = (hash: string): PendingSubmission => ({
  hash,
  envelopeXdr: "AAAA",
  accountID: "1",
  testnet: false,
  sourceAccount: "GABC",
  sequence: "9007199254740993",
  expiresAt: null,
  ledger: 1000,
  submittedAt: 1_800_000_000_000
})

const stubStorage = (setItem: (key: string, value: string) => void) =>
  vi.stubGlobal("localStorage", { getItem: (name: string) => storage.get(name) ?? null, setItem })

beforeEach(() => {
  storage = new Map()
  stubStorage((name, value) => void storage.set(name, value))
})
afterEach(() => vi.unstubAllGlobals())

test("saves, reads and removes", () => {
  expect(readPendingSubmissions()).toEqual([])
  expect(savePendingSubmission(createEntry("a"))).toBe(true)
  expect(savePendingSubmission(createEntry("b"))).toBe(true)
  expect(readPendingSubmissions()).toEqual([createEntry("a"), createEntry("b")])

  removePendingSubmission("a")
  removePendingSubmission("unknown")
  expect(readPendingSubmissions()).toEqual([createEntry("b")])
})

test("replaces an entry with the same hash", () => {
  savePendingSubmission(createEntry("a"))
  savePendingSubmission({ ...createEntry("a"), cannotApplySince: 5 })
  expect(readPendingSubmissions()).toEqual([{ ...createEntry("a"), cannotApplySince: 5 }])
})

test.each(["", "{", "null", "{}", '"text"', "[null, 1]"])("treats broken content as empty: %s", content => {
  storage.set(key, content)
  expect(readPendingSubmissions()).toEqual([])
  expect(savePendingSubmission(createEntry("a"))).toBe(true)
  expect(readPendingSubmissions()).toEqual([createEntry("a")])
})

test("returns false if the storage is full, and keeps what is there", () => {
  savePendingSubmission(createEntry("a"))
  stubStorage(() => {
    throw new DOMException("The quota has been exceeded", "QuotaExceededError")
  })
  expect(savePendingSubmission(createEntry("b"))).toBe(false)
  expect(() => removePendingSubmission("unknown")).not.toThrow()
  expect(readPendingSubmissions()).toEqual([createEntry("a")])
})
