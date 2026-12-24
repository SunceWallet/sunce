import { describe, expect, test } from "vitest"
import type { StoredHistoryEntry } from "~Generic/lib/cache-db"
import { buildHistoryPage, HistorySource, loadHistoryPage } from "./history-page"

const issuer = "GISSUER"
const token = (ledger: number, position = 1) => BigInt(ledger) * BigInt(2 ** 32) + BigInt(position * 4096)

const transaction = (ledger: number) => ({
  created_at: `at ${ledger}`,
  envelope_xdr: `xdr ${ledger}`,
  hash: `hash ${ledger}`,
  paging_token: String(token(ledger))
})
const effect = (ledger: number, index = 1, type = "account_credited", operation = 1) => ({
  created_at: `at ${ledger}`,
  paging_token: `${token(ledger) + BigInt(operation)}-${index}`,
  type,
  ...(type === "trade"
    ? {
        offer_id: "7",
        sold_amount: "2",
        sold_asset_type: "native",
        bought_amount: String(index),
        bought_asset_type: "credit_alphanum4",
        bought_asset_code: "TOK",
        bought_asset_issuer: issuer
      }
    : { amount: String(index), asset_type: "native", starting_balance: "5" })
})
const ledgersOf = (entries: StoredHistoryEntry[]) =>
  entries.map(({ pagingToken }) => Number(BigInt(pagingToken) / BigInt(2 ** 32)))

test("combines both answers to entries", () => {
  const { entries } = buildHistoryPage(
    "asc",
    { records: [transaction(1), transaction(3), transaction(4)], isFull: false, latestLedger: 9 },
    {
      records: [
        effect(1, 1, "account_created"),
        effect(2, 1, "trade", 3),
        effect(3, 1, "account_debited", 2),
        effect(3, 2, "trade", 2),
        effect(4, 1, "signer_created")
      ],
      isFull: false,
      latestLedger: 9
    }
  )
  const trade = (operation: number, bought: string) => ({
    operation,
    offerID: "7",
    amounts: [
      { asset: "XLM", amount: "-2" },
      { asset: `${issuer}:TOK`, amount: bought }
    ]
  })
  const details = (ledger: number) => ({ pagingToken: String(token(ledger)), createdAt: `at ${ledger}` })
  const own = (ledger: number) => ({ transaction: { hash: `hash ${ledger}`, envelopeXdr: `xdr ${ledger}` } })
  expect(entries).toEqual([
    { ...details(1), ...own(1), effects: [{ operation: 1, amounts: [{ asset: "XLM", amount: "5" }] }] },
    { ...details(2), effects: [trade(3, "1")] },
    {
      ...details(3),
      ...own(3),
      effects: [{ operation: 2, amounts: [{ asset: "XLM", amount: "-1" }] }, trade(2, "2")]
    },
    { ...details(4), ...own(4), effects: [] }
  ])
})

describe("covers", () => {
  const all = [1, 2, 3, 4, 5, 6]
  // Each case: what ends the transactions, what ends the effects, the ledgers that are left, and whether there are more
  type End = { isFull?: boolean; upTo?: number; latest?: number; elder?: number }
  const build = (order: "asc" | "desc", [transactions, effects]: [End, End]) => {
    const answer = <T>({ elder = 0, isFull = false, latest = 9, upTo }: End, create: (ledger: number) => T) => {
      const known = all.filter(ledger => ledger <= latest && ledger >= elder)
      const wanted = known.filter(ledger => (order === "asc" ? ledger <= (upTo ?? 9) : ledger >= (upTo ?? 0)))
      const records = (order === "asc" ? wanted : wanted.reverse()).map(create)
      return { elderLedger: order === "desc" && !isFull ? elder : undefined, isFull, latestLedger: latest, records }
    }
    const page = buildHistoryPage(
      order,
      answer(transactions, transaction),
      answer(effects, ledger => effect(ledger))
    )
    return [ledgersOf(page.entries), page.moreAvailable]
  }
  const full = (upTo: number, latest = 9) => ({ isFull: true, upTo, latest })

  test.each<[string, [End, End], number[], boolean]>([
    ["everything if both are short", [{ latest: 9 }, { latest: 9 }], all, false],
    ["a full page of transactions with its last one", [full(3), { latest: 9 }], [1, 2, 3], true],
    ["a full page of effects without its last transaction", [{ latest: 9 }, full(4)], [1, 2, 3], true],
    ["the shorter one of two full pages", [full(5), full(3)], [1, 2], true],
    ["what a server for effects that is behind knows", [{ latest: 9 }, { latest: 4 }], [1, 2, 3, 4], false],
    ["what a server for transactions that is behind knows", [{ latest: 2 }, { latest: 9 }], [1, 2], false],
    ["less than a full page if the other server is behind", [full(5), { latest: 3 }], [1, 2, 3], false],
    ["a full page if the other server is behind, but not that much", [full(2), { latest: 3 }], [1, 2], true]
  ])("%s, for newer history", (_, ends, ledgers, moreAvailable) => {
    expect(build("asc", ends)).toEqual([ledgers, moreAvailable])
  })

  test.each<[string, [End, End], number[], boolean]>([
    ["everything if both are short", [{ latest: 9 }, { latest: 9 }], [6, 5, 4, 3, 2, 1], false],
    ["a full page of transactions with its last one", [full(3), { latest: 9 }], [6, 5, 4, 3], true],
    ["a full page of effects without its last transaction", [{ latest: 9 }, full(3)], [6, 5, 4], true],
    ["nothing newer than what both servers know", [{ latest: 9 }, { latest: 4 }], [4, 3, 2, 1], false],
    ["nothing older than what both servers have", [{ latest: 9 }, { latest: 9, elder: 3 }], [6, 5, 4, 3], false],
    ["the same with a shorter history of transactions", [{ elder: 4 }, {}], [6, 5, 4], false]
  ])("%s, for older history", (_, ends, ledgers, moreAvailable) => {
    expect(build("desc", ends)).toEqual([ledgers, moreAvailable])
  })
})

/** `history` is oldest first. Every request goes to the server that `pick` returns */
function createSource(
  history: { ledger: number; isOwn: boolean; effects: ReturnType<typeof effect>[] }[],
  pick: () => { elder?: number; isMissing?: boolean; latest?: number } | Error = () => ({})
) {
  const requests: string[] = []
  const elders = new Map<string, number>()
  const source: HistorySource = {
    async request(endpoint, { cursor, limit, order }) {
      requests.push(`${endpoint} ${order} ${cursor ?? "-"}`)
      const server = pick()
      if (server instanceof Error) throw server
      const { elder = 0, isMissing, latest = 1e6 } = server
      elders.set(String(elder), elder)
      if (isMissing) return { latestLedger: latest, server: String(elder) }

      const position = (pagingToken: string) => {
        const [id, index = "0"] = pagingToken.split("-")
        return BigInt(id) * BigInt(1e6) + BigInt(index)
      }
      const known = history.filter(({ ledger }) => ledger >= elder && ledger <= latest)
      const records: { paging_token: string }[] =
        endpoint === "transactions"
          ? known.filter(({ isOwn }) => isOwn).map(({ ledger }) => transaction(ledger))
          : known.flatMap(({ effects }) => effects)
      const wanted = records.filter(({ paging_token }) => {
        if (!cursor) return true
        return order === "asc" ? position(paging_token) > position(cursor) : position(paging_token) < position(cursor)
      })
      return {
        latestLedger: latest,
        records: (order === "asc" ? wanted : wanted.reverse()).slice(0, limit),
        server: String(elder)
      }
    },
    fetchElderLedger: async server => elders.get(server)!
  }
  return { requests, source }
}

const fill = (ledger: number, count = 1) => ({
  ledger,
  isOwn: false,
  effects: Array.from({ length: count }, (_, index) => effect(ledger, index + 1, "trade"))
})
const payment = (ledger: number) => ({ ledger, isOwn: true, effects: [effect(ledger)] })

test("asks both lists for what follows the transaction at the cursor", async () => {
  const { requests, source } = createSource([payment(1), payment(2), payment(3)])
  const cursor = String(token(2))
  expect(ledgersOf((await loadHistoryPage(source, { cursor, limit: 2, order: "asc" })).entries)).toEqual([3])
  expect(ledgersOf((await loadHistoryPage(source, { cursor, limit: 2, order: "desc" })).entries)).toEqual([1])
  expect(requests).toEqual([
    `transactions asc ${cursor}`,
    `effects asc ${token(2, 2)}-0`,
    `transactions desc ${cursor}`,
    `effects desc ${cursor}-0`
  ])
})

test.each(["asc", "desc"] as const)("a transaction with more effects than a page is complete (%s)", async order => {
  const { requests, source } = createSource([fill(1, 20), payment(2), fill(3, 20)])
  const { entries, moreAvailable } = await loadHistoryPage(source, { limit: 2, order })
  expect(ledgersOf(entries).slice(0, 2)).toEqual(order === "asc" ? [1, 2] : [3, 2])
  expect(entries[0].effects.map(({ amounts }) => Number(amounts[1].amount))).toEqual(
    Array.from({ length: 20 }, (_, index) => index + 1)
  )
  expect(moreAvailable).toBe(true)
  // 8 effects each
  expect(requests.filter(request => request.startsWith("effects"))).toHaveLength(3)
})

test("404: nothing if both servers say so, and a failure if only one does", async () => {
  const load = (...missing: boolean[]) => {
    const { source } = createSource([payment(1)], () => ({ isMissing: missing.shift() }))
    return loadHistoryPage(source, { limit: 2, order: "desc" })
  }
  expect(await load(true, true)).toMatchObject({ entries: [], endOfHistory: true, moreAvailable: false })
  await expect(load(true, false)).rejects.toThrow("Only one of the servers")
  await expect(load(false, true)).rejects.toThrow("Only one of the servers")
})

test("older history does not come from a server that has not got to the cursor yet", async () => {
  const load = (...latest: number[]) => {
    const { source } = createSource([payment(1), payment(5), payment(6)], () => ({ latest: latest.shift() }))
    return loadHistoryPage(source, { cursor: String(token(6)), limit: 3, order: "desc" })
  }
  expect(ledgersOf((await load(6, 6)).entries)).toEqual([5, 1])
  await expect(load(6, 4)).rejects.toThrow("too far behind")
  await expect(load(4, 6)).rejects.toThrow("too far behind")
})

test("history only ends if both servers have all of it", async () => {
  const load = (...elders: number[]) => {
    const { source } = createSource([payment(5), payment(6)], () => ({ elder: elders.shift() }))
    return loadHistoryPage(source, { limit: 3, order: "desc" })
  }
  expect(await load(0, 0)).toMatchObject({ endOfHistory: true })
  expect(await load(0, 3)).toMatchObject({ endOfHistory: false })
  expect(await load(3, 0)).toMatchObject({ endOfHistory: false })
})

test("random histories, servers and failures never leave a hole or an incomplete entry", async () => {
  const seed = Number(process.env.SEED) || 1 + Math.floor(Math.random() * 1e9)
  let state = seed
  const random = (below: number) => {
    // MINSTD, as `Math.random` cannot be repeated
    state = (state * 48271) % 2147483647
    return Math.floor((state / 2147483647) * below)
  }

  for (let round = 0; round < 50; round++) {
    const history: Parameters<typeof createSource>[0] = []
    const context = `SEED=${seed}, round ${round}`
    let ledger = 1
    const grow = (count: number) => {
      for (let i = 0; i < count; i++) {
        ledger += 1 + random(3)
        const isOwn = random(3) > 0
        const effectCount = random(12) === 0 ? 30 : random(4) + (isOwn ? 0 : 1)
        const types = isOwn ? ["account_credited", "trade", "data_created"] : ["trade"]
        history.push({
          ledger,
          isOwn,
          effects: Array.from({ length: effectCount }, (_, index) =>
            effect(ledger, index + 1, types[random(types.length)])
          )
        })
      }
    }
    grow(random(40))

    // The first server is complete. Others are behind, have less history, or fail
    let isTrouble = true
    const elder = random(ledger)
    const { source } = createSource(history, () => {
      if (!isTrouble || random(2) === 0) return { latest: ledger }
      return random(4) === 0 ? Error("Failed") : { elder: random(2) * elder, latest: Math.max(0, ledger - random(20)) }
    })
    const getExpected = () => {
      const transactions = history.filter(({ isOwn }) => isOwn).map(item => transaction(item.ledger))
      const effects = history.flatMap(item => item.effects)
      const all = { isFull: false, latestLedger: ledger }
      return buildHistoryPage("asc", { ...all, records: transactions }, { ...all, records: effects }).entries
    }
    let expected = getExpected()

    const limit = 1 + random(6)
    let saved: StoredHistoryEntry[] = []
    let isComplete = false
    const check = () => {
      const start = expected.findIndex(({ pagingToken }) => pagingToken === saved[0]?.pagingToken)
      expect(saved, context).toEqual(saved.length > 0 ? expected.slice(start, start + saved.length) : [])
      if (isComplete && saved.length > 0) expect(start, context).toBe(0)
    }
    const load = async (order: "asc" | "desc") => {
      const cursor = saved.length > 0 ? saved[order === "asc" ? saved.length - 1 : 0].pagingToken : undefined
      // The client only asks servers that still have the ledger of the cursor
      const isTooOld = cursor && ledgersOf([{ pagingToken: cursor } as StoredHistoryEntry])[0] < elder
      const wasTrouble = isTrouble
      if (isTooOld) isTrouble = false
      try {
        const page = await loadHistoryPage(source, { cursor, limit, order })
        saved = order === "asc" ? [...saved, ...page.entries] : [...page.entries].reverse().concat(saved)
        if (order === "desc" && saved.length > 0) isComplete = isComplete || page.endOfHistory
        check()
        return page
      } catch (error) {
        if (!/^Failed$|too far behind/.test((error as Error).message)) throw error
        return undefined
      } finally {
        isTrouble = wasTrouble
      }
    }

    for (let step = 0; step < 10; step++) {
      if (saved.length === 0 || random(2) === 0) {
        await load("desc")
      } else {
        const page = await load("asc")
        // Or it would ask the same again and again
        if (page?.moreAvailable) expect(page.entries.length, context).toBeGreaterThan(0)
      }
      if (random(3) === 0) {
        grow(random(15))
        expected = getExpected()
      }
    }

    // Once all is well, everything arrives
    isTrouble = false
    while (!(await load("desc"))!.endOfHistory);
    while ((await load("asc"))!.moreAvailable);
    expect(saved, context).toEqual(expected)
  }
})
