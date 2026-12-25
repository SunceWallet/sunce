import BigNumber from "big.js"
import { Asset, Keypair } from "@stellar/stellar-sdk"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"
import { DecodedTransactionResponse, HistoryRow } from "~Generic/hooks/_caches"
import { getFillPriceText, groupOrderFills } from "./orderFillGroups"

const issuer = Keypair.random().publicKey()
const xlm = Asset.native()
const usdc = new Asset("USDC", issuer)
const eurmtl = new Asset("EURMTL", issuer)

const createFill = (sold: Asset, soldAmount: string, bought: Asset, boughtAmount: string) => ({
  sold: { asset: sold, amount: BigNumber(soldAmount) },
  bought: { asset: bought, amount: BigNumber(boughtAmount) }
})

const fill = (key: string, time: string, sold = xlm, bought = usdc, soldAmount = "8", boughtAmount = "1") => ({
  created_at: time,
  fill: createFill(sold, soldAmount, bought, boughtAmount),
  key,
  paging_token: key
})

const payment = (key: string, time: string) =>
  ({ created_at: time, hash: key, key, paging_token: key }) as DecodedTransactionResponse

/** The keys of single rows, and those of the fills in each group with a "+" if it may grow */
const summarize = (rows: HistoryRow[], olderRowsAvailable = false) =>
  groupOrderFills(rows, olderRowsAvailable).map((row) =>
    "fills" in row ? row.fills.map(({ key }) => key).join(" ") + (row.mayGrow ? " +" : "") : row.key
  )

const noon = "2026-12-23T12:00:00Z"

beforeAll(() => void vi.stubEnv("TZ", "Europe/Podgorica"))
afterAll(() => void vi.unstubAllEnvs())

describe("groupOrderFills", () => {
  test("G2: alternating pairs become one row each, at the place of their newest fill", () => {
    const rows = [fill("5", noon), fill("4", noon, xlm, eurmtl), fill("3", noon), fill("2", noon, xlm, eurmtl)]
    expect(summarize(rows)).toEqual(["5 3", "4 2"])
  })

  test("G3: a transaction of the account ends the run", () => {
    const rows = [fill("5", noon), fill("4", noon), payment("3", noon), fill("2", noon), fill("1", noon)]
    expect(summarize(rows)).toEqual(["5 4", "3", "2 1"])
  })

  test("G4: splits by day, in the time zone of the device", () => {
    const rows = [
      fill("4", "2026-12-23T23:30:00Z"),
      fill("3", "2026-12-23T23:00:00Z"),
      fill("2", "2026-12-23T22:59:59Z"),
      fill("1", "2026-12-22T23:00:00Z")
    ]
    expect(summarize(rows)).toEqual(["4 3", "2 1"])
  })

  test("G5: the two directions of a pair are not netted", () => {
    const rows = [fill("4", noon), fill("3", noon, usdc, xlm), fill("2", noon), fill("1", noon, usdc, xlm)]
    expect(summarize(rows)).toEqual(["4 2", "3 1"])
  })

  test("G7: a single fill stays as it is", () => {
    const rows = [fill("1", noon)]
    expect(groupOrderFills(rows, true)[0]).toBe(rows[0])
  })

  test("G10: only the groups of the last day in the last run may grow", () => {
    const next = "2026-12-24T12:00:00Z"
    const last = [fill("4", noon), fill("3", noon, xlm, eurmtl), fill("2", noon), fill("1", noon, xlm, eurmtl)]
    const rows = [fill("9", noon), fill("8", noon), payment("7", noon), ...last]
    expect(summarize(rows, true)).toEqual(["9 8", "7", "4 2 +", "3 1 +"])
    expect(summarize(rows, false)).toEqual(["9 8", "7", "4 2", "3 1"])
    expect(summarize([fill("6", next), fill("5", next), ...last], true)).toEqual(["6 5", "4 2 +", "3 1 +"])
    expect(summarize([fill("6", next), fill("5", next), payment("0", noon)], true)).toEqual(["6 5", "0"])
  })

  test("sums without rounding errors, and has the time of the newest fill", () => {
    const newest = "2026-12-23T13:00:00Z"
    const rows = [
      fill("3", newest, xlm, usdc, "0.1", "922337203685.4775807"),
      fill("2", noon, xlm, usdc, "0.2", "0.0000001")
    ]
    const [group] = groupOrderFills(rows, false)
    expect(group).toMatchObject({ created_at: newest })
    expect("fills" in group && group.fill.sold.amount.toFixed()).toBe("0.3")
    expect("fills" in group && group.fill.bought.amount.toFixed()).toBe("922337203685.4775808")
  })

  test("one transaction that filled two pairs adds to both groups", () => {
    const rows = [
      { ...fill("2-a", noon), paging_token: "2" },
      { ...fill("2-b", noon, xlm, eurmtl), paging_token: "2" },
      fill("1-a", noon),
      fill("1-b", noon, xlm, eurmtl)
    ]
    expect(summarize(rows)).toEqual(["2-a 1-a", "2-b 1-b"])
  })

  test("the key stays the same when newer fills are added", () => {
    const rows = [fill("2", noon), fill("1", noon)]
    const [before] = groupOrderFills(rows, false)
    const [after] = groupOrderFills([fill("3", noon), ...rows], false)
    expect(after.key).toBe(before.key)
  })
})

describe("getFillPriceText", () => {
  test.each([
    ["XLM sold", createFill(xlm, "120", usdc, "14.49"), "1 USDC = 8.2816 XLM"],
    ["XLM bought", createFill(usdc, "14.49", xlm, "120"), "1 USDC = 8.2816 XLM"],
    ["no XLM", createFill(usdc, "10", eurmtl, "25"), "1 USDC = 2.5 EURMTL"],
    ["below 1", createFill(eurmtl, "3000", usdc, "0.037"), "1 EURMTL = 0.000012333 USDC"],
    ["rounded up to 1", createFill(eurmtl, "10000000", usdc, "9999999"), "1 EURMTL = 1 USDC"],
    ["nothing bought", createFill(xlm, "0.0000001", usdc, "0"), ""],
    ["nothing sold", createFill(xlm, "0", usdc, "0.0000001"), ""]
  ])("%s", (_, fillToTest, expected) => {
    expect(getFillPriceText(fillToTest)).toBe(expected)
  })
})
