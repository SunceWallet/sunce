import type { Horizon } from "@stellar/stellar-sdk"
import type { BalanceLine } from "~Generic/lib/account"
import type { BalanceEffect, StoredHistoryEntry } from "~Generic/lib/cache-db"
import { stringifyAsset } from "~Generic/lib/stellar"

type Order = "asc" | "desc"
type TransactionRecord = Pick<
  Horizon.HorizonApi.TransactionResponse,
  "created_at" | "envelope_xdr" | "hash" | "paging_token"
>
/** They have different fields, depending on their type */
type EffectRecord = { created_at: string; paging_token: string; type: string } & Record<string, any>

/** What the servers said about one of the two lists, from the cursor on */
export interface HistoryAnswer<T> {
  records: T[]
  /** Whether the last page of it was full, so there may be more */
  isFull: boolean
  /** What the servers knew for sure when they answered. The oldest one of its pages */
  latestLedger: number
  /** Only needed for older history, if the last page was short. 0: no server has older ledgers */
  elderLedger?: number
}

export interface HistorySource {
  /**
   * Without records if the answer is a 404. `latestLedger` has to be asked for before the page, as Horizon does not
   * send it along with these two lists. Otherwise one of them could have a ledger that the other one does not have yet
   */
  request(
    endpoint: "transactions" | "effects",
    query: { cursor?: string; limit: number; order: Order }
  ): Promise<{ latestLedger: number; records?: any[]; server: string }>
  /** The oldest ledger that the server has right now. 0 if no other server has older ones */
  fetchElderLedger(server: string): Promise<number>
}

export interface LoadedHistoryPage {
  /** In the requested order. Can be fewer or more than the limit */
  entries: StoredHistoryEntry[]
  /** Whether to ask again from the last entry. If the server is behind, that would not help */
  moreAvailable: boolean
  endOfHistory: boolean
  /** That of the server that is further behind */
  latestLedger: number
  /** Of all transactions that the server sent, also of those that are not in `entries` */
  hashes: string[]
}

const EFFECTS_PER_TRANSACTION = 4

// The upper 32 bits of a paging token are the ledger, the lowest 12 the position of the operation in its transaction
const LEDGER = BigInt(2 ** 32)
const TRANSACTION = BigInt(4096)

function parseEffectToken(effect: EffectRecord) {
  const operationID = BigInt(effect.paging_token.split("-")[0])
  const operation = operationID % TRANSACTION
  return { operation: Number(operation), transaction: operationID - operation }
}

function toBalanceEffect(effect: EffectRecord): BalanceEffect | undefined {
  const { operation } = parseEffectToken(effect)
  const change = (sign: "" | "-", amount: string, prefix = "") => ({
    asset: stringifyAsset({
      asset_type: effect[`${prefix}asset_type`],
      asset_code: effect[`${prefix}asset_code`],
      asset_issuer: effect[`${prefix}asset_issuer`]
    } as BalanceLine),
    amount: sign + amount
  })

  switch (effect.type) {
    case "account_created":
      return { operation, amounts: [{ asset: "XLM", amount: effect.starting_balance }] }
    case "account_credited":
      return { operation, amounts: [change("", effect.amount)] }
    case "account_debited":
      return { operation, amounts: [change("-", effect.amount)] }
    case "trade":
      return {
        operation,
        offerID: String(effect.offer_id),
        amounts: [change("-", effect.sold_amount, "sold_"), change("", effect.bought_amount, "bought_")]
      }
    default:
      return undefined
  }
}

/** Only the part of the history that both answers cover. The rest would be incomplete */
export function buildHistoryPage(
  order: Order,
  transactions: HistoryAnswer<TransactionRecord>,
  effects: HistoryAnswer<EffectRecord>
) {
  const isNewer = order === "asc"
  const isBefore = (a: bigint, b: bigint) => (isNewer ? a < b : a > b)

  // The last position that each of them covers, and why it ends there
  const ends: { reason: "transactions" | "effects" | "ledger"; token: bigint }[] = []
  if (transactions.isFull) {
    const last = transactions.records[transactions.records.length - 1]
    ends.push({ reason: "transactions", token: BigInt(last.paging_token) })
  }
  if (effects.isFull) {
    // The transaction of the last one may have more
    const { transaction } = parseEffectToken(effects.records[effects.records.length - 1])
    ends.push({ reason: "effects", token: transaction + BigInt(isNewer ? -1 : 1) })
  }

  const latestLedger = Math.min(transactions.latestLedger, effects.latestLedger)
  const latestToken = BigInt(latestLedger + 1) * LEDGER - BigInt(1)
  if (isNewer) {
    ends.push({ reason: "ledger", token: latestToken })
  } else {
    for (const { elderLedger, isFull } of [transactions, effects]) {
      if (isFull) continue
      if (elderLedger === undefined) throw Error("The oldest ledger is needed to know what a short page covers")
      ends.push({ reason: "ledger", token: BigInt(elderLedger) * LEDGER })
    }
  }
  const end = ends.reduce((a, b) => (isBefore(b.token, a.token) ? b : a))
  const isCovered = (token: bigint) => !isBefore(end.token, token) && token <= latestToken

  const entries = new Map<bigint, StoredHistoryEntry>()
  for (const record of transactions.records) {
    const token = BigInt(record.paging_token)
    if (isCovered(token)) {
      entries.set(token, {
        pagingToken: record.paging_token,
        createdAt: record.created_at,
        effects: [],
        transaction: { hash: record.hash, envelopeXdr: record.envelope_xdr }
      })
    }
  }
  // Oldest first, so an entry is the same in both directions
  for (const effect of isNewer ? effects.records : [...effects.records].reverse()) {
    const { transaction: token } = parseEffectToken(effect)
    const balanceEffect = toBalanceEffect(effect)
    if (!balanceEffect || !isCovered(token)) continue

    if (!entries.has(token) && effect.type === "trade") {
      entries.set(token, { pagingToken: String(token), createdAt: effect.created_at, effects: [] })
    }
    entries.get(token)?.effects.push(balanceEffect)
  }

  return {
    entries: Array.from(entries)
      .sort(([a], [b]) => (isBefore(a, b) ? -1 : 1))
      .map(([, entry]) => entry),
    latestLedger,
    /** Whether a full page is what ends the covered part */
    moreAvailable: end.reason !== "ledger",
    /** The next page would start at the same cursor again, as a single transaction has more effects than a page */
    needsMoreEffects: entries.size === 0 && end.reason === "effects"
  }
}

/** Rejects if the two answers do not fit together. Nothing of them may be saved then */
export async function loadHistoryPage(
  source: HistorySource,
  { cursor, limit, order }: { cursor?: string; limit: number; order: Order }
): Promise<LoadedHistoryPage> {
  const effectsLimit = limit * EFFECTS_PER_TRANSACTION
  // Skips the effects of the transaction at the cursor
  const effectsCursor = cursor && `${order === "asc" ? BigInt(cursor) + TRANSACTION : cursor}-0`

  const [transactionsReply, firstEffectsReply] = await Promise.all([
    source.request("transactions", { cursor, limit, order }),
    source.request("effects", { cursor: effectsCursor, limit: effectsLimit, order })
  ])
  let effectsReply = firstEffectsReply
  const { latestLedger } = firstEffectsReply
  const effects: HistoryAnswer<EffectRecord> = { records: [], isFull: false, latestLedger }

  // Asked for after the page, as the server may have deleted ledgers just before
  const getElderLedger = async (isShort: boolean, server: string) =>
    order === "desc" && isShort ? source.fetchElderLedger(server) : undefined

  const isFull = transactionsReply.records?.length === limit
  const transactions: HistoryAnswer<TransactionRecord> = {
    records: transactionsReply.records || [],
    isFull,
    latestLedger: transactionsReply.latestLedger,
    elderLedger: await getElderLedger(!isFull, transactionsReply.server)
  }

  while (true) {
    if (!transactionsReply.records !== !effectsReply.records) {
      throw Error("Only one of the servers has a history of this account")
    }
    const records = effectsReply.records || []
    effects.records = effects.records.concat(records)
    effects.isFull = records.length === effectsLimit
    effects.latestLedger = Math.min(effects.latestLedger, effectsReply.latestLedger)
    effects.elderLedger = await getElderLedger(!effects.isFull, effectsReply.server)

    const { needsMoreEffects, ...page } = buildHistoryPage(order, transactions, effects)
    if (order === "desc" && cursor && BigInt(page.latestLedger) < BigInt(cursor) / LEDGER) {
      // It would leave out what is between its latest ledger and the cursor
      throw Error("A server is too far behind to know what comes before the saved history")
    }
    if (!needsMoreEffects) {
      return {
        ...page,
        endOfHistory: order === "desc" && transactions.elderLedger === 0 && effects.elderLedger === 0,
        hashes: transactions.records.map(({ hash }) => hash)
      }
    }
    effectsReply = await source.request("effects", {
      cursor: records[records.length - 1].paging_token,
      limit: effectsLimit,
      order
    })
  }
}
