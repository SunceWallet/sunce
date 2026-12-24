import { FeeBumpTransaction, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk"

export function decodeTransaction(envelopeXdr: string, testnet: boolean): Transaction {
  const decoded = TransactionBuilder.fromXDR(envelopeXdr, testnet ? Networks.TESTNET : Networks.PUBLIC)
  return decoded instanceof FeeBumpTransaction ? decoded.innerTransaction : decoded
}
