import BigNumber from "big.js"
import { HistoryRow, OrderFillResponse } from "~Generic/hooks/_caches"
import { OrderFill } from "~Generic/lib/paymentSummary"
import { stringifyAsset } from "~Generic/lib/stellar"

/** Several fills of one pair and day, see doc/group-trades-in-history.md */
export interface OrderFillGroup {
  /** That of the newest fill */
  created_at: string
  /** The sums */
  fill: OrderFill
  /** Newest first */
  fills: OrderFillResponse[]
  /** That of the oldest fill, so it stays the same when new ones arrive */
  key: string
  /** Older history that is not loaded yet could add to it */
  mayGrow: boolean
}

const getDay = (row: HistoryRow) => new Date(row.created_at).toDateString()

function sumFills(fills: OrderFillResponse[]): OrderFill {
  const { bought, sold } = fills[0].fill
  const sum = (side: "bought" | "sold") => fills.reduce((total, { fill }) => total.add(fill[side].amount), BigNumber(0))
  return { bought: { ...bought, amount: sum("bought") }, sold: { ...sold, amount: sum("sold") } }
}

/** Takes the rows newest first. Fills only move past other fills, never past a transaction of the account */
export function groupOrderFills(rows: HistoryRow[], olderRowsAvailable: boolean): (HistoryRow | OrderFillGroup)[] {
  const result: (HistoryRow | OrderFillResponse[])[] = []
  let run = new Map<string, OrderFillResponse[]>()

  for (const row of rows) {
    if (!("fill" in row)) {
      run = new Map()
      result.push(row)
      continue
    }
    const id = [getDay(row), stringifyAsset(row.fill.sold.asset), stringifyAsset(row.fill.bought.asset)].join()
    const known = run.get(id)
    if (known) {
      known.push(row)
    } else {
      const fills = [row]
      run.set(id, fills)
      result.push(fills)
    }
  }

  const lastRun = Array.from(run.values())
  return result.map((item) => {
    if (!Array.isArray(item)) return item
    if (item.length === 1) return item[0]
    return {
      created_at: item[0].created_at,
      fill: sumFills(item),
      fills: item,
      key: item[item.length - 1].key,
      mayGrow: olderRowsAvailable && lastRun.includes(item) && getDay(item[0]) === getDay(rows[rows.length - 1])
    }
  })
}

/** Per unit of the asset that is not XLM, as in the list of open orders. Empty if there is no price */
export function getFillPriceText({ bought, sold }: OrderFill): string {
  if (bought.amount.eq(0) || sold.amount.eq(0)) return ""

  const [base, quote] = sold.asset.isNative() ? [bought, sold] : [sold, bought]
  const price = quote.amount.div(base.amount)
  const rounded = price.lt(1) ? BigNumber(price.toPrecision(5)) : price.round(4)
  return `1 ${base.asset.getCode()} = ${rounded.toFixed()} ${quote.asset.getCode()}`
}
