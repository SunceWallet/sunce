import BigNumber from "big.js"
import {
  Account,
  Asset,
  extractBaseAddress,
  Keypair,
  Operation,
  Transaction,
  TransactionBuilder,
  xdr
} from "@stellar/stellar-sdk"

const LEDGER_INTERVAL = 5000
const FIRST_LEDGER = 60_000_000
const FEE_PER_OPERATION = BigInt(100)
const BASE_RESERVE = BigInt(5_000_000)
const MAX_LIMIT = "922337203685.4775807"

export interface Offer {
  id: string
  selling: string
  buying: string
  amount: bigint
  price: string
  lastModified: number
}

/** A trade with an order of somebody else. The other side is the source of the operation */
export interface Fill {
  owner: string
  offerID: string
  /** Of what the order sells */
  amount: string
  /** The one that causes it, starting with 1. Default: 1 */
  operation?: number
}

export interface NewTransaction {
  /** Default: an account with lots of XLM, which also issues TEST */
  from?: string
  /** Default: a path payment from that account to itself, which goes through the orders in `fills` */
  operations?: xdr.Operation[]
  fills?: Fill[]
}

export interface AccountState {
  id: string
  sequence: bigint
  /** Keyed by "native" or "CODE:ISSUER" */
  balances: Record<string, { balance: bigint; limit: bigint }>
  signers: { key: string; weight: number }[]
  thresholds: { low: number; med: number; high: number }
  offers: Offer[]
  data: Record<string, string>
  homeDomain?: string
  lastModified: number
}

export interface ClosedLedger {
  sequence: number
  closedAt: number
  accounts: Map<string, AccountState>
}

export interface HistoryRecord {
  ledger: number
  paging_token: string
  [key: string]: any
}

export interface SubmissionResult {
  status: number
  body: any
  applied: boolean
}

// shortcut: takes the medium threshold for everything. Tell them apart once a test has accounts with different ones
function isAuthorized(account: AccountState, transaction: Transaction) {
  const hash = transaction.hash()
  const weight = account.signers
    .filter(({ key }) =>
      transaction.signatures.some(signature => Keypair.fromPublicKey(key).verify(hash, signature.signature()))
    )
    .reduce((sum, signer) => sum + signer.weight, 0)
  return weight >= Math.max(account.thresholds.med, 1)
}

/** An operation that fails the way Stellar would, as opposed to a gap in this fake */
class OperationFailure extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

export const toStroops = (amount: string) => {
  const [integer, fraction = ""] = amount.split(".")
  return BigInt(integer + fraction.padEnd(7, "0"))
}

export const fromStroops = (stroops: bigint) => {
  const digits = stroops.toString().padStart(8, "0")
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`
}

const assetID = (asset: Asset) => (asset.isNative() ? "native" : `${asset.getCode()}:${asset.getIssuer()}`)
const parseAsset = (id: string) => (id === "native" ? Asset.native() : new Asset(id.split(":")[0], id.split(":")[1]))
const baseAccount = (address: string) => (address.startsWith("M") ? extractBaseAddress(address) : address)

export function assetFields(id: string, prefix = "") {
  if (id === "native") {
    return { [`${prefix}asset_type`]: "native" }
  }
  const [code, issuer] = id.split(":")
  return {
    [`${prefix}asset_type`]: code.length > 4 ? "credit_alphanum12" : "credit_alphanum4",
    [`${prefix}asset_code`]: code,
    [`${prefix}asset_issuer`]: issuer
  }
}

export const subentryCount = (account: AccountState) =>
  Object.keys(account.balances).length -
  1 +
  account.offers.length +
  Object.keys(account.data).length +
  account.signers.filter(signer => signer.key !== account.id).length

export function liabilities(account: AccountState, asset: string) {
  let buying = BigInt(0)
  let selling = BigInt(0)
  for (const offer of account.offers) {
    if (offer.selling === asset) selling += offer.amount
    if (offer.buying === asset) {
      buying += toStroops(
        BigNumber(fromStroops(offer.amount))
          .mul(offer.price)
          .toFixed(7)
      )
    }
  }
  return { buying, selling }
}

function debit(account: AccountState, asset: string, amount: bigint) {
  if (asset.endsWith(`:${account.id}`)) return
  const line = account.balances[asset]
  if (!line) throw new OperationFailure("op_src_no_trust")

  const reserve = asset === "native" ? BigInt(2 + subentryCount(account)) * BASE_RESERVE : BigInt(0)
  if (line.balance - reserve - liabilities(account, asset).selling < amount) {
    throw new OperationFailure("op_underfunded")
  }
  line.balance -= amount
}

function credit(account: AccountState | undefined, asset: string, amount: bigint) {
  if (!account) throw new OperationFailure("op_no_destination")
  if (asset.endsWith(`:${account.id}`)) return
  const line = account.balances[asset]
  if (!line) throw new OperationFailure("op_no_trust")
  if (line.balance + amount > line.limit) throw new OperationFailure("op_line_full")
  line.balance += amount
}

function changeOffer(
  account: AccountState,
  change: { id: string; selling: string; buying: string; amount: string; price: string },
  ledger: number,
  newID: string
) {
  const existing = account.offers.find(offer => offer.id === change.id)
  if (change.id !== "0" && !existing) throw new OperationFailure("op_offer_not_found")

  account.offers = account.offers.filter(offer => offer !== existing)
  const amount = toStroops(change.amount)
  if (amount === BigInt(0)) return

  if (!account.balances[change.selling]) throw new OperationFailure("op_sell_no_trust")
  if (!account.balances[change.buying]) throw new OperationFailure("op_buy_no_trust")

  // shortcut: orders never match each other, they only sit in the book. Tests say what is filled, see `addTransaction`
  account.offers.push({
    id: existing ? existing.id : newID,
    selling: change.selling,
    buying: change.buying,
    amount,
    price: change.price,
    lastModified: ledger
  })
  if (account.balances[change.selling].balance < liabilities(account, change.selling).selling) {
    throw new OperationFailure("op_underfunded")
  }
}

/** Takes it out of the order, and returns what the other side has to pay */
function reduceOffer(account: AccountState, offer: Offer, amount: string, ledger: number) {
  if (toStroops(amount) > offer.amount) throw Error(`Order ${offer.id} only has ${fromStroops(offer.amount)} left`)
  offer.amount -= toStroops(amount)
  offer.lastModified = ledger
  if (offer.amount === BigInt(0)) account.offers = account.offers.filter(({ id }) => id !== offer.id)
  return BigNumber(amount)
    .mul(offer.price)
    .toFixed(7)
}

/** In seconds. The app animates transactions of the last 10 s, which a whole list of them would not be */
export const HISTORY_AGE = 60

interface OperationContext {
  accounts: Map<string, AccountState>
  edit: (id: string) => AccountState | undefined
  ledger: number
  operationID: string
  sourceID: string
  addEffect: (account: string, type: string, typeIndex: number, fields?: object) => void
}

/** One Stellar network: accounts, history, and the rules for submitting to it */
export class Ledger {
  readonly closed: ClosedLedger[]
  /** Oldest first, one transaction per ledger, including failed ones */
  readonly transactions: HistoryRecord[] = []
  readonly effects: HistoryRecord[] = []

  private readonly bank = Keypair.random().publicKey()
  /** Behind until the app starts, see `startApp` */
  private timeOffset = -HISTORY_AGE * 1000

  constructor(readonly passphrase: string) {
    this.closed = [{ sequence: FIRST_LEDGER, closedAt: this.now(), accounts: new Map() }]
    this.createAccount(this.bank, "10000000000")
  }

  get latest() {
    return this.closed[this.closed.length - 1]
  }

  now() {
    return Date.now() + this.timeOffset
  }

  advanceTime(seconds: number) {
    this.timeOffset += seconds * 1000
    this.closeOverdue()
  }

  /** Real ledgers close every 5 s, with or without transactions */
  closeOverdue() {
    if (this.now() - this.latest.closedAt >= LEDGER_INTERVAL) {
      this.close(this.latest.accounts)
    }
  }

  createAccount(id: string, balance: string, signers: string[] = [], offers = 0) {
    const ledger = this.latest.sequence + 1
    const account: AccountState = {
      id,
      sequence: BigInt(ledger) * BigInt(2 ** 32),
      balances: { native: { balance: toStroops(balance), limit: toStroops(MAX_LIMIT) } },
      signers: [id, ...signers].map(key => ({ key, weight: 1 })),
      thresholds: signers.length > 0 ? { low: 2, med: 2, high: 2 } : { low: 0, med: 0, high: 0 },
      offers: [],
      data: {},
      lastModified: ledger
    }
    if (offers > 0) {
      const token = `TEST:${this.bank}`
      account.balances[token] = { balance: BigInt(0), limit: toStroops(MAX_LIMIT) }
      account.offers = Array.from({ length: offers }, (_, index) => ({
        id: String(ledger * 1000 + index),
        selling: "native",
        buying: token,
        amount: toStroops("1"),
        price: String(index + 1),
        lastModified: ledger
      }))
    }
    this.close(new Map(this.latest.accounts).set(id, account))
  }

  addPayment(accountID: string, payment: { amount: string; from?: string; pathPayment?: boolean }) {
    const from = payment.from || this.bank
    if (!this.latest.accounts.has(from)) this.createAccount(from, "1000000")

    const native = Asset.native()
    const operation = payment.pathPayment
      ? // The minimum differs from what arrives, so the exact amount is only known from the effects
        Operation.pathPaymentStrictSend({
          sendAsset: native,
          sendAmount: payment.amount,
          destination: accountID,
          destAsset: native,
          destMin: BigNumber(payment.amount)
            .div(2)
            .toFixed(7),
          path: []
        })
      : Operation.payment({ destination: accountID, amount: payment.amount, asset: native })
    return this.addTransaction({ from, operations: [operation] })
  }

  /** Returns its hash */
  addTransaction({ from = this.bank, fills = [], operations = [this.payThrough(fills)] }: NewTransaction) {
    const source = new Account(from, String(this.latest.accounts.get(from)!.sequence))
    const builder = new TransactionBuilder(source, { fee: "100", networkPassphrase: this.passphrase })
    operations.forEach(operation => builder.addOperation(operation))
    const transaction = builder.setTimeout(0).build()

    const result = this.apply(transaction, { fills })
    if (!result.applied) {
      throw Error(`Could not add a transaction to the fake ledger: ${JSON.stringify(result.body.extras.result_codes)}`)
    }
    return transaction.hash().toString("hex")
  }

  private findOffer({ offerID, owner }: Fill, accounts = this.latest.accounts) {
    const offer = accounts.get(owner)?.offers.find(({ id }) => id === offerID)
    if (!offer) throw Error(`${owner} has no order ${offerID}`)
    return offer
  }

  private payThrough(fills: Fill[]) {
    if (fills.length === 0) throw Error("A transaction needs operations or fills")
    const { buying, selling } = this.findOffer(fills[0])
    return Operation.pathPaymentStrictSend({
      sendAsset: parseAsset(buying),
      sendAmount: fills[0].amount,
      destination: this.bank,
      destAsset: parseAsset(selling),
      destMin: "0.0000001",
      path: []
    })
  }

  /** Checks and applies a transaction as Horizon does. An identical one gets the original result */
  submit(envelopeXdr: string): SubmissionResult {
    const transaction = TransactionBuilder.fromXDR(envelopeXdr, this.passphrase) as Transaction
    const hash = transaction.hash()
    const known = this.transactions.find(record => record.hash === hash.toString("hex"))
    if (known) return { ...this.resultOf(known), applied: false }

    this.closeOverdue()
    const source = this.latest.accounts.get(baseAccount(transaction.source))
    const maxTime = Number(transaction.timeBounds?.maxTime || 0)

    if (maxTime > 0 && maxTime * 1000 < this.now()) return this.reject(envelopeXdr, "tx_too_late")
    if (!source) return this.reject(envelopeXdr, "tx_no_source_account")
    if (BigInt(transaction.sequence) !== source.sequence + BigInt(1)) return this.reject(envelopeXdr, "tx_bad_seq")

    if (!isAuthorized(source, transaction)) return this.reject(envelopeXdr, "tx_bad_auth")

    return this.apply(transaction, { checkSignatures: true })
  }

  hashOf(envelopeXdr: string) {
    return TransactionBuilder.fromXDR(envelopeXdr, this.passphrase)
      .hash()
      .toString("hex")
  }

  private resultOf(record: HistoryRecord) {
    return record.successful
      ? { status: 200, body: record }
      : this.reject(record.envelope_xdr, "tx_failed", record.operation_codes)
  }

  private close(accounts: Map<string, AccountState>) {
    const now = this.now()
    const passed = Math.max(1, Math.floor((now - this.latest.closedAt) / LEDGER_INTERVAL))
    this.closed.push({ sequence: this.latest.sequence + passed, closedAt: now, accounts })
  }

  private reject(envelopeXdr: string, transaction: string, operations?: string[]): SubmissionResult {
    return {
      applied: false,
      status: 400,
      body: {
        type: "https://stellar.org/horizon-errors/transaction_failed",
        title: "Transaction Failed",
        status: 400,
        extras: { envelope_xdr: envelopeXdr, result_codes: { transaction, operations } }
      }
    }
  }

  /** Transactions that tests add to the history have no signatures */
  private apply(
    transaction: Transaction,
    { checkSignatures = false, fills = [] }: { checkSignatures?: boolean; fills?: Fill[] }
  ): SubmissionResult {
    const sourceID = baseAccount(transaction.source)
    // Closing decides the ledger number, which the changed accounts and orders then carry
    this.close(this.latest.accounts)
    const ledger = this.latest
    const createdAt = new Date(ledger.closedAt).toISOString().replace(/\.\d+/, "")
    const token = BigInt(ledger.sequence) * BigInt(2 ** 32) + BigInt(4096)
    const charged = FEE_PER_OPERATION * BigInt(transaction.operations.length)

    const change = (accounts: Map<string, AccountState>) => (id: string) => {
      const account = accounts.get(id)
      if (!account) return undefined
      const copy = { ...structuredClone(account), lastModified: ledger.sequence }
      accounts.set(id, copy)
      return copy
    }

    // The sequence number and the fee are used up even if an operation fails
    const afterFee = new Map(ledger.accounts)
    const source = change(afterFee)(sourceID)!
    source.sequence = BigInt(transaction.sequence)
    source.balances.native.balance -= charged

    const accounts = new Map(afterFee)
    const effects: HistoryRecord[] = []
    const codes: string[] = []

    transaction.operations.forEach((operation, index) => {
      const operationID = token + BigInt(index + 1)
      let effectIndex = 0
      try {
        const operationSource = accounts.get(baseAccount(operation.source || transaction.source))
        if (checkSignatures && operationSource && !isAuthorized(operationSource, transaction)) {
          throw new OperationFailure("op_bad_auth")
        }
        const context: OperationContext = {
          accounts,
          edit: change(accounts),
          ledger: ledger.sequence,
          operationID: String(operationID),
          sourceID: baseAccount(operation.source || transaction.source),
          addEffect: (account, type, typeIndex, fields = {}) => {
            effectIndex += 1
            effects.push({
              id: `${String(operationID).padStart(19, "0")}-${String(effectIndex).padStart(10, "0")}`,
              paging_token: `${operationID}-${effectIndex}`,
              ledger: ledger.sequence,
              transaction_hash: transaction.hash().toString("hex"),
              account,
              type,
              type_i: typeIndex,
              created_at: createdAt,
              ...fields
            })
          }
        }
        this.applyOperation(operation, context)
        fills
          .filter(fill => (fill.operation || 1) === index + 1)
          .forEach(fill => this.applyFill(operation, fill, context))
        codes.push("op_success")
      } catch (error) {
        if (!(error instanceof OperationFailure)) throw error
        codes.push(error.code)
      }
    })

    const successful = codes.every(code => code === "op_success")
    ledger.accounts = successful ? accounts : afterFee

    const hash = transaction.hash().toString("hex")
    const record: HistoryRecord = {
      id: hash,
      hash,
      paging_token: String(token),
      ledger: ledger.sequence,
      successful,
      created_at: createdAt,
      source_account: sourceID,
      source_account_sequence: transaction.sequence,
      fee_account: sourceID,
      fee_charged: String(charged),
      max_fee: transaction.fee,
      operation_count: transaction.operations.length,
      envelope_xdr: transaction.toEnvelope().toXDR("base64"),
      memo_type: transaction.memo.type,
      memo: transaction.memo.value ? String(transaction.memo.value) : undefined,
      signatures: transaction.signatures.map(signature => signature.signature().toString("base64")),
      operation_codes: codes,
      participants: this.participants(transaction)
    }
    this.transactions.push(record)
    if (successful) this.effects.push(...effects)

    return { ...this.resultOf(record), applied: successful }
  }

  private participants(transaction: Transaction) {
    const ids = [transaction.source]
    for (const operation of transaction.operations as any[]) {
      ids.push(...[operation.source, operation.destination].filter(Boolean))
    }
    return Array.from(new Set(ids.map(baseAccount)))
  }

  /** Trades have no other effects, only the path payment around them has */
  private applyFill(operation: Operation, fill: Fill, context: OperationContext) {
    const { accounts, addEffect, edit, ledger, operationID, sourceID } = context
    const owner = edit(fill.owner)!
    const taker = edit(sourceID)!
    const offer = this.findOffer(fill, accounts)
    const { buying, id, selling } = offer
    const sold = BigNumber(fill.amount).toFixed(7)
    const bought = reduceOffer(owner, offer, sold, ledger)

    debit(owner, selling, toStroops(sold))
    credit(owner, buying, toStroops(bought))

    // A path payment has moved its own amounts already
    if (operation.type !== "pathPaymentStrictSend" && operation.type !== "pathPaymentStrictReceive") {
      const ownOffer = taker.offers.find(own => own.id === operationID || own.id === (operation as any).offerId)
      if (ownOffer) reduceOffer(taker, ownOffer, bought, ledger)
      debit(taker, buying, toStroops(bought))
      credit(taker, selling, toStroops(sold))
    }

    const addTrade = (account: string, seller: string, give: [string, string], take: [string, string]) =>
      addEffect(account, "trade", 33, {
        seller,
        offer_id: id,
        sold_amount: give[1],
        ...assetFields(give[0], "sold_"),
        bought_amount: take[1],
        ...assetFields(take[0], "bought_")
      })
    addTrade(sourceID, fill.owner, [buying, bought], [selling, sold])
    addTrade(fill.owner, sourceID, [selling, sold], [buying, bought])
  }

  private applyOperation(operation: Operation, context: OperationContext) {
    const { accounts, addEffect, edit, sourceID } = context
    const source = edit(sourceID)
    if (!source) throw new OperationFailure("op_no_source_account")

    const move = (to: string, sent: [string, string], received: [string, string]) => {
      debit(source, sent[0], toStroops(sent[1]))
      credit(edit(to), received[0], toStroops(received[1]))
      addEffect(to, "account_credited", 2, { ...assetFields(received[0]), amount: received[1] })
      addEffect(sourceID, "account_debited", 3, { ...assetFields(sent[0]), amount: sent[1] })
    }

    switch (operation.type) {
      case "payment": {
        const asset = assetID(operation.asset)
        return move(baseAccount(operation.destination), [asset, operation.amount], [asset, operation.amount])
      }
      case "createAccount": {
        const id = operation.destination
        if (accounts.has(id)) throw new OperationFailure("op_already_exists")
        if (toStroops(operation.startingBalance) < BASE_RESERVE * BigInt(2)) {
          throw new OperationFailure("op_low_reserve")
        }
        debit(source, "native", toStroops(operation.startingBalance))
        accounts.set(id, {
          id,
          sequence: BigInt(context.ledger) * BigInt(2 ** 32),
          balances: { native: { balance: toStroops(operation.startingBalance), limit: toStroops(MAX_LIMIT) } },
          signers: [{ key: id, weight: 1 }],
          thresholds: { low: 0, med: 0, high: 0 },
          offers: [],
          data: {},
          lastModified: context.ledger
        })
        addEffect(id, "account_created", 0, { starting_balance: operation.startingBalance })
        addEffect(sourceID, "account_debited", 3, { asset_type: "native", amount: operation.startingBalance })
        return
      }
      // Assets convert 1:1, as the quotes from the path endpoints say
      case "pathPaymentStrictSend": {
        if (toStroops(operation.sendAmount) < toStroops(operation.destMin)) {
          throw new OperationFailure("op_under_dest_min")
        }
        return move(
          baseAccount(operation.destination),
          [assetID(operation.sendAsset), operation.sendAmount],
          [assetID(operation.destAsset), operation.sendAmount]
        )
      }
      case "pathPaymentStrictReceive": {
        if (toStroops(operation.destAmount) > toStroops(operation.sendMax)) {
          throw new OperationFailure("op_over_source_max")
        }
        return move(
          baseAccount(operation.destination),
          [assetID(operation.sendAsset), operation.destAmount],
          [assetID(operation.destAsset), operation.destAmount]
        )
      }
      case "changeTrust": {
        const asset = assetID(operation.line as Asset)
        const limit = toStroops(operation.limit)
        const existing = source.balances[asset]
        if (!existing && !accounts.has(asset.split(":")[1])) throw new OperationFailure("op_no_issuer")
        if (limit < (existing?.balance || BigInt(0))) throw new OperationFailure("op_invalid_limit")

        const fields = { ...assetFields(asset), limit: operation.limit }
        if (limit === BigInt(0)) {
          delete source.balances[asset]
          return addEffect(sourceID, "trustline_removed", 21, fields)
        }
        source.balances[asset] = { balance: existing?.balance || BigInt(0), limit }
        return existing
          ? addEffect(sourceID, "trustline_updated", 22, fields)
          : addEffect(sourceID, "trustline_created", 20, fields)
      }
      // Creating, changing and cancelling an order has no effects on Stellar either
      case "manageSellOffer":
        return changeOffer(
          source,
          {
            id: operation.offerId,
            selling: assetID(operation.selling),
            buying: assetID(operation.buying),
            amount: operation.amount,
            price: operation.price
          },
          context.ledger,
          context.operationID
        )
      case "manageBuyOffer":
        return changeOffer(
          source,
          {
            id: operation.offerId,
            selling: assetID(operation.selling),
            buying: assetID(operation.buying),
            amount: BigNumber(operation.buyAmount)
              .mul(operation.price)
              .toFixed(7),
            price: BigNumber(1)
              .div(operation.price)
              .toFixed(7)
          },
          context.ledger,
          context.operationID
        )
      case "manageData": {
        const existed = operation.name in source.data
        if (!operation.value) {
          if (!existed) throw new OperationFailure("op_data_name_not_found")
          delete source.data[operation.name]
          return addEffect(sourceID, "data_removed", 41, { name: operation.name })
        }
        const value = operation.value.toString("base64")
        source.data[operation.name] = value
        return existed
          ? addEffect(sourceID, "data_updated", 42, { name: operation.name, value })
          : addEffect(sourceID, "data_created", 40, { name: operation.name, value })
      }
      case "setOptions": {
        const { homeDomain, lowThreshold, masterWeight, medThreshold, highThreshold } = operation
        const signer = operation.signer as { ed25519PublicKey?: string; weight?: number } | undefined

        if (homeDomain !== undefined) source.homeDomain = homeDomain
        if (lowThreshold !== undefined) source.thresholds.low = Number(lowThreshold)
        if (medThreshold !== undefined) source.thresholds.med = Number(medThreshold)
        if (highThreshold !== undefined) source.thresholds.high = Number(highThreshold)
        if (masterWeight !== undefined) {
          source.signers.find(({ key }) => key === sourceID)!.weight = Number(masterWeight)
        }
        if (signer?.ed25519PublicKey) {
          const key = signer.ed25519PublicKey
          const weight = Number(signer.weight)
          const existed = source.signers.some(existing => existing.key === key)
          source.signers = source.signers.filter(existing => existing.key !== key)
          if (weight > 0) source.signers.push({ key, weight })

          const [type, index] =
            weight === 0
              ? (["signer_removed", 11] as const)
              : existed
              ? (["signer_updated", 12] as const)
              : (["signer_created", 10] as const)
          addEffect(sourceID, type, index, { weight, public_key: key, key })
        }
        return
      }
      case "accountMerge": {
        const destination = baseAccount(operation.destination)
        if (subentryCount(source) > 0) throw new OperationFailure("op_has_sub_entries")
        const amount = source.balances.native.balance
        credit(edit(destination), "native", amount)
        accounts.delete(sourceID)
        addEffect(sourceID, "account_debited", 3, { asset_type: "native", amount: fromStroops(amount) })
        addEffect(destination, "account_credited", 2, { asset_type: "native", amount: fromStroops(amount) })
        addEffect(sourceID, "account_removed", 1)
        return
      }
      default:
        throw Error(`The fake ledger does not support ${operation.type} yet`)
    }
  }
}
