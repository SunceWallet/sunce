import { FeeBumpTransaction, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"

export function decodeTransaction(envelopeXdr: string, testnet: boolean): Transaction {
  const decoded = TransactionBuilder.fromXDR(envelopeXdr, testnet ? Networks.TESTNET : Networks.PUBLIC)
  return decoded instanceof FeeBumpTransaction ? decoded.innerTransaction : decoded
}

/** Its envelope only has a limit for one of the amounts. The exact one is in the effects */
export function hasPathPayment(transaction: Transaction): boolean {
  return transaction.operations.some(
    operation => operation.type === "pathPaymentStrictSend" || operation.type === "pathPaymentStrictReceive"
  )
}
