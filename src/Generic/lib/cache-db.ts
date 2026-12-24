import { DBSchema, IDBPDatabase, IDBPTransaction, openDB } from "idb"
import type { Horizon } from "@stellar/stellar-sdk"

export type SnapshotType = "account" | "offers"

export interface Snapshot<T = unknown> {
  type: SnapshotType
  accountID: string
  value: T // as sent by the server, before predicted updates
  fetchedAt: number // ms
  ledger: number
}

export interface StoredTransaction {
  hash: string
  pagingToken: string
  envelopeXdr: string // base64
  createdAt: string
  sourceAccount: string
  sourceAccountSequence: string
  /** This account's own effects. Missing until fetched successfully */
  effects?: Horizon.ServerApi.EffectRecord[]
}

export interface BalanceEffect {
  /** Position in the transaction, starting with 1 */
  operation: number
  /** Only for trades */
  offerID?: string
  /** Negative if the account paid it. A trade has two. `asset` as in `stringifyAsset` */
  amounts: { asset: string; amount: string }[]
}

/** Will replace `StoredTransaction`, see doc/trades-in-history.md */
export interface StoredHistoryEntry {
  pagingToken: string
  createdAt: string
  /** This account's own ones that change a balance, oldest first. Always complete */
  effects: BalanceEffect[]
  /** Missing if the account only had an order filled by it */
  transaction?: { hash: string; envelopeXdr: string }
}

export interface HistoryRange {
  newest?: string
  oldest?: string
  endReached: boolean
}

/** Its presence means that the oldest saved transaction is the account's first one */
interface HistoryEnd {
  type: "historyEnd"
  accountID: string
}

/** Mainnet only, so the keys have no network */
interface Schema extends DBSchema {
  snapshots: { key: [string, string]; value: Snapshot | HistoryEnd } // type, account
  transactions: { key: [string, string]; value: StoredTransaction } // account, padded paging token
}

type Table = "snapshots" | "transactions"

let connection: Promise<IDBPDatabase<Schema>> | undefined

function connect() {
  if (!connection) {
    const forget = () => (connection = undefined)
    connection = openConnection(forget)
    // Try again next time
    connection.catch(forget)
  }
  return connection
}

// Async, as a missing `indexedDB` makes `openDB` throw at once
async function openConnection(onClose: () => void) {
  const db = await openDB<Schema>("sunce-cache", 1, {
    upgrade(database) {
      database.createObjectStore("snapshots")
      database.createObjectStore("transactions")
    },
    blocking() {
      // Another tab has a newer version of the app, and cannot upgrade the database until we close it
      db.close()
      onClose()
    },
    terminated: onClose
  })
  return db
}

/** All or nothing: whatever fails in `run`, nothing of it is saved */
async function write(run: (tx: IDBPTransaction<Schema, Table[], "readwrite">) => Promise<unknown>) {
  const tx = (await connect()).transaction(["snapshots", "transactions"], "readwrite")
  // A failure in `run` comes first, and must not leave this one unhandled
  tx.done.catch(() => undefined)

  try {
    await run(tx)
  } catch (error) {
    try {
      tx.abort()
    } catch (abortError) {
      // It is aborted already
    }
    throw error
  }
  await tx.done
}

/** Padded, so that they sort as numbers. They are 64 bit integers */
const padToken = (pagingToken: string) => pagingToken.padStart(20, "0")
const unpadToken = (key: string) => key.replace(/^0+(?=.)/, "")

/** An array sorts after every string */
const accountRange = (accountID: string) => IDBKeyRange.bound([accountID], [accountID, []])

// Snapshots. Never reject: a broken or full database reads as empty and ignores writes

export async function readSnapshots(type: SnapshotType, accountIDs: string[]): Promise<Snapshot[]> {
  try {
    const { store } = (await connect()).transaction("snapshots")
    const snapshots = await Promise.all(accountIDs.map(accountID => store.get([type, accountID])))
    return snapshots.filter((snapshot): snapshot is Snapshot => snapshot !== undefined)
  } catch (error) {
    return []
  }
}

/** Ignores an older ledger */
export async function saveSnapshot(snapshot: Snapshot): Promise<void> {
  try {
    await write(async tx => {
      const store = tx.objectStore("snapshots")
      const key: [string, string] = [snapshot.type, snapshot.accountID]
      const saved = (await store.get(key)) as Snapshot | undefined

      if (!saved || saved.ledger <= snapshot.ledger) {
        await store.put(snapshot, key)
      }
    })
  } catch (error) {
    // The app works without
  }
}

// History. Rejects if the database cannot be used, so a caller never moves past a hole

export async function readHistoryRange(accountID: string): Promise<HistoryRange> {
  const tx = (await connect()).transaction(["snapshots", "transactions"])
  const transactions = tx.objectStore("transactions")
  const range = accountRange(accountID)

  const [first, last, end] = await Promise.all([
    transactions.openKeyCursor(range, "next"),
    transactions.openKeyCursor(range, "prev"),
    tx.objectStore("snapshots").getKey(["historyEnd", accountID])
  ])
  return {
    newest: last ? unpadToken(last.key[1]) : undefined,
    oldest: first ? unpadToken(first.key[1]) : undefined,
    endReached: end !== undefined
  }
}

/** Newest first */
export async function readTransactions(
  accountID: string,
  { before, limit }: { before?: string; limit: number }
): Promise<StoredTransaction[]> {
  const { store } = (await connect()).transaction("transactions")
  const range = before
    ? IDBKeyRange.bound([accountID], [accountID, padToken(before)], false, true)
    : accountRange(accountID)
  const transactions: StoredTransaction[] = []
  let cursor = limit > 0 ? await store.openCursor(range, "prev") : null

  while (cursor) {
    transactions.push(cursor.value)
    cursor = transactions.length < limit ? await cursor.continue() : null
  }
  return transactions
}

export async function saveTransactions(
  accountID: string,
  transactions: StoredTransaction[],
  { endReached = false }: { endReached?: boolean } = {}
): Promise<void> {
  await write(async tx => {
    const store = tx.objectStore("transactions")
    const saveTransaction = async (transaction: StoredTransaction) => {
      const key: [string, string] = [accountID, padToken(transaction.pagingToken)]
      // Pages overlap. A saved transaction never changes, but may have got its effects since
      if (transaction.effects || (await store.getKey(key)) === undefined) {
        await store.put(transaction, key)
      }
    }

    await Promise.all([
      ...transactions.map(saveTransaction),
      endReached && tx.objectStore("snapshots").put({ type: "historyEnd", accountID }, ["historyEnd", accountID])
    ])
  })
}

export async function saveTransactionEffects(
  accountID: string,
  pagingToken: string,
  effects: Horizon.ServerApi.EffectRecord[]
): Promise<void> {
  await write(async tx => {
    const store = tx.objectStore("transactions")
    const key: [string, string] = [accountID, padToken(pagingToken)]
    const transaction = await store.get(key)

    if (!transaction) {
      throw Error(`Transaction ${pagingToken} is not saved`)
    }
    await store.put({ ...transaction, effects }, key)
  })
}

async function deleteKeys(accountID: string, snapshotTypes: (SnapshotType | "historyEnd")[]) {
  await write(tx =>
    Promise.all([
      tx.objectStore("transactions").delete(accountRange(accountID)),
      ...snapshotTypes.map(type => tx.objectStore("snapshots").delete([type, accountID]))
    ])
  )
}

export async function clearHistory(accountID: string): Promise<void> {
  await deleteKeys(accountID, ["historyEnd"])
}

export async function deleteAccountData(accountID: string): Promise<void> {
  await deleteKeys(accountID, ["account", "offers", "historyEnd"])
}
