import BigNumber from "big.js"
import { Asset, extractBaseAddress, Operation, Transaction } from "@stellar/stellar-sdk"
import type { BalanceEffect } from "./cache-db"
import { parseAssetID } from "./stellar"

export type PaymentSummary = {
  asset: Asset
  balanceChange: BigNumber
  publicKeys: string[]
  selfPaymentAmount?: BigNumber
}[]

function addBalanceChange(
  balanceChanges: PaymentSummary,
  asset: Asset,
  amount: BigNumber,
  publicKeys: string[] = []
) {
  const summaryItem = balanceChanges.find(assetBalanceChange => assetBalanceChange.asset.equals(asset))

  if (summaryItem) {
    summaryItem.balanceChange = summaryItem.balanceChange.add(amount)
    summaryItem.publicKeys = summaryItem.publicKeys.concat(publicKeys)
  } else {
    balanceChanges.push({ asset, balanceChange: amount, publicKeys })
  }
}

export function baseAccount(address: string) {
  return address.startsWith("M") ? extractBaseAddress(address) : address
}

export function isSentBy(accountID: string, operation: Operation, transaction: Transaction) {
  return baseAccount(operation.source || transaction.source) === baseAccount(accountID)
}

/** Orders of the account that were filled by an operation of somebody else, summed per pair of assets */
export interface OrderFill {
  sold: { asset: Asset; amount: BigNumber }
  bought: { asset: Asset; amount: BigNumber }
}

export interface ExactAmounts {
  /** All that the transaction itself changed. Empty if that adds up to nothing */
  total: PaymentSummary
  /** Without the trades of own orders */
  payments: PaymentSummary
  fills: OrderFill[]
}

/** `transaction` is missing if the account only had an order filled by it */
export function getExactAmounts(
  accountID: string,
  effects: BalanceEffect[],
  transaction?: Transaction
): ExactAmounts {
  const total: PaymentSummary = []
  const payments: PaymentSummary = []
  const fills = new Map<string, OrderFill>()

  for (const { amounts, offerID, operation: position } of effects) {
    const changes = amounts.map(({ amount, asset }) => ({ amount: BigNumber(amount), asset: parseAssetID(asset) }))
    const operation = transaction?.operations[position - 1]

    if (offerID === undefined) {
      changes.forEach(({ amount, asset }) => {
        addBalanceChange(total, asset, amount)
        addBalanceChange(payments, asset, amount)
      })
    } else if (!transaction || !operation || !isSentBy(accountID, operation, transaction)) {
      const [sold, bought] = changes
      const pair = amounts.map(({ asset }) => asset).join()
      const known = fills.get(pair)
      fills.set(pair, {
        sold: { asset: sold.asset, amount: sold.amount.abs().add(known?.sold.amount || 0) },
        bought: { asset: bought.asset, amount: bought.amount.add(known?.bought.amount || 0) }
      })
    } else if (operation.type !== "pathPaymentStrictSend" && operation.type !== "pathPaymentStrictReceive") {
      // The amounts of a path payment are in its other effects already
      changes.forEach(({ amount, asset }) => addBalanceChange(total, asset, amount))
    }
  }

  // Effects do not tell who the other side is
  const estimate = transaction ? getPaymentSummary(accountID, transaction) : []
  const finish = (summary: PaymentSummary) =>
    summary
      .filter(({ balanceChange }) => !balanceChange.eq(0))
      .map(item => ({ ...item, publicKeys: estimate.find(({ asset }) => asset.equals(item.asset))?.publicKeys || [] }))

  return { total: finish(total), payments: finish(payments), fills: Array.from(fills.values()) }
}

export function getPaymentSummary(accountID: string, transaction: Transaction): PaymentSummary {
  const account = baseAccount(accountID)
  const balanceChanges: PaymentSummary = []
  const selfPayments: PaymentSummary = []

  for (const operation of transaction.operations) {
    if (
      operation.type !== "payment" &&
      operation.type !== "createAccount" &&
      operation.type !== "pathPaymentStrictSend" &&
      operation.type !== "pathPaymentStrictReceive"
    ) {
      continue
    }

    const source = operation.source || transaction.source
    const isSender = baseAccount(source) === account
    const isRecipient = baseAccount(operation.destination) === account
    if (!isSender && !isRecipient) continue

    if (operation.type === "pathPaymentStrictSend" || operation.type === "pathPaymentStrictReceive") {
      if (isSender) {
        addBalanceChange(
          balanceChanges,
          operation.sendAsset,
          BigNumber(operation.type === "pathPaymentStrictSend" ? operation.sendAmount : operation.sendMax).mul(-1),
          isRecipient ? [] : [operation.destination]
        )
      }

      if (isRecipient) {
        addBalanceChange(
          balanceChanges,
          operation.destAsset,
          BigNumber(operation.type === "pathPaymentStrictSend" ? operation.destMin : operation.destAmount),
          isSender ? [] : [source]
        )
      }
      continue
    }

    const amount = BigNumber(operation.type === "payment" ? operation.amount : operation.startingBalance)
    const asset = operation.type === "payment" ? operation.asset : Asset.native()
    if (isSender && isRecipient) {
      addBalanceChange(selfPayments, asset, amount)
    } else if (isRecipient) {
      addBalanceChange(balanceChanges, asset, amount, [source])
    } else {
      addBalanceChange(balanceChanges, asset, amount.mul(-1), [operation.destination])
    }
  }

  if (balanceChanges.length) return balanceChanges

  // History shows the amount moved to self while the account's balance change is zero.
  return selfPayments.map(({ asset, publicKeys, balanceChange: selfPaymentAmount }) => ({
    asset,
    publicKeys,
    balanceChange: BigNumber(0),
    selfPaymentAmount
  }))
}
