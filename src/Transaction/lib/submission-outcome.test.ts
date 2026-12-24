import { describe, expect, test } from "vitest"
import { applyCheck, decideOutcome, newTransactionPolicy, Observation, PendingSubmission } from "./submission-outcome"

const expiresAt = 1_800_000_090
// Above 2^53, where floats can't tell neighbours apart
const sequence = "9007199254740993"

const entry: PendingSubmission = {
  hash: "abc",
  envelopeXdr: "AAAA",
  accountID: "1",
  testnet: false,
  sourceAccount: "GABC",
  sequence,
  expiresAt,
  ledger: 1000,
  submittedAt: (expiresAt - 90) * 1000
}

const notFound: Observation = {
  accountSequence: "9007199254740992",
  ledgerClosedAt: expiresAt - 60,
  transaction: null
}

describe("decideOutcome", () => {
  const response = { status: 400, data: { extras: { result_codes: { transaction: "tx_failed" } } } }

  test("found and successful: succeeded, even if it is expired and the sequence is used", () => {
    const observation = {
      accountSequence: sequence,
      ledgerClosedAt: expiresAt + 100,
      transaction: { successful: true, response: { status: 200, data: {} } }
    }
    expect(decideOutcome(entry, observation)).toEqual({ type: "succeeded" })
  })

  test("found and not successful: failed, with the reason", () => {
    const observation = { ...notFound, accountSequence: sequence, transaction: { successful: false, response } }
    expect(decideOutcome(entry, observation)).toEqual({ type: "failed", response })
  })

  test("not found and past the expiry: cannot apply", () => {
    expect(decideOutcome(entry, { ...notFound, ledgerClosedAt: expiresAt + 3600 }).type).toBe("cannot-apply")
  })

  test("not found and the sequence is used: cannot apply", () => {
    expect(decideOutcome(entry, { ...notFound, accountSequence: "9007199254741000" }).type).toBe("cannot-apply")
  })

  test("not found otherwise: open", () => {
    expect(decideOutcome(entry, notFound).type).toBe("open")
  })

  test.each([
    [-1, "open"],
    [0, "open"],
    [1, "cannot-apply"]
  ])("ledger closed %i s after the expiry: %s", (seconds, expected) => {
    expect(decideOutcome(entry, { ...notFound, ledgerClosedAt: expiresAt + seconds }).type).toBe(expected)
  })

  test.each([
    ["9007199254740992", "open"],
    ["9007199254740993", "cannot-apply"],
    ["9007199254740994", "cannot-apply"]
  ])("account sequence %s: %s", (accountSequence, expected) => {
    expect(decideOutcome(entry, { ...notFound, accountSequence }).type).toBe(expected)
  })

  test("without an expiry, only the sequence settles it", () => {
    const withoutExpiry = { ...entry, expiresAt: null }
    const muchLater = { ...notFound, ledgerClosedAt: expiresAt * 2 }
    expect(decideOutcome(withoutExpiry, muchLater).type).toBe("open")
    expect(decideOutcome(withoutExpiry, { ...muchLater, accountSequence: sequence }).type).toBe("cannot-apply")
  })
})

describe("applyCheck", () => {
  const cannotApply = { type: "cannot-apply" } as const
  const start = 1_800_000_000_000

  test("needs two cannot-apply checks at least 10 s apart", () => {
    const first = applyCheck(entry, cannotApply, start)
    expect(first.outcome).toBe(undefined)

    const second = applyCheck(first.entry, cannotApply, start + 9000)
    expect(second.outcome).toBe(undefined)
    expect(applyCheck(second.entry, cannotApply, start + 9999).outcome).toBe(undefined)
    expect(applyCheck(second.entry, cannotApply, start + 10_000).outcome).toEqual(cannotApply)
  })

  test("starts over after an open check", () => {
    const first = applyCheck(entry, cannotApply, start)
    const open = applyCheck(first.entry, { type: "open" }, start + 5000)
    expect(open.outcome).toBe(undefined)

    const again = applyCheck(open.entry, cannotApply, start + 10_000)
    expect(again.outcome).toBe(undefined)
    expect(applyCheck(again.entry, cannotApply, start + 20_000).outcome).toEqual(cannotApply)
  })

  test("starts over if the clock was set back", () => {
    const first = applyCheck(entry, cannotApply, start)
    const second = applyCheck(first.entry, cannotApply, start - 3_600_000)
    expect(second.outcome).toBe(undefined)
    expect(applyCheck(second.entry, cannotApply, start - 3_590_000).outcome).toEqual(cannotApply)
  })

  test("other results are final at once", () => {
    const failed = { type: "failed", response: { status: 400, data: {} } } as const
    for (const check of [{ type: "succeeded" } as const, failed, { type: "unknown" } as const]) {
      expect(applyCheck(entry, check, start).outcome).toEqual(check)
    }
  })

  test("does not change the given entry", () => {
    applyCheck(entry, cannotApply, start)
    expect(entry.cannotApplySince).toBe(undefined)
  })
})

describe("newTransactionPolicy", () => {
  const longLived = { ...entry, hash: "long", expiresAt: expiresAt + 3600 }
  const withoutExpiry = { ...entry, hash: "none", expiresAt: null }

  test("allows if nothing is open", () => {
    expect(newTransactionPolicy([], "1", false)).toBe("allow")
  })

  test("blocks while a short-lived one is open, also next to others", () => {
    expect(newTransactionPolicy([entry], "1", false)).toBe("block")
    expect(newTransactionPolicy([longLived, entry], "1", false)).toBe("block")
  })

  test("warns for a longer or no expiry", () => {
    expect(newTransactionPolicy([longLived], "1", false)).toBe("warn")
    expect(newTransactionPolicy([withoutExpiry], "1", false)).toBe("warn")
  })

  test("short-lived means at most 2 minutes", () => {
    const withLifetime = (seconds: number) => ({ ...entry, submittedAt: (expiresAt - seconds) * 1000 })
    expect(newTransactionPolicy([withLifetime(120)], "1", false)).toBe("block")
    expect(newTransactionPolicy([withLifetime(121)], "1", false)).toBe("warn")
  })

  test("ignores other accounts, and the same account on the other network", () => {
    expect(newTransactionPolicy([entry], "2", false)).toBe("allow")
    expect(newTransactionPolicy([entry], "1", true)).toBe("allow")
  })
})
