import { Keypair, Transaction, xdr } from "@stellar/stellar-sdk"
import { TransactionStellarUri } from "@suncewallet/stellar-uri"
import { isStellarWebAuthTransaction } from "~Generic/lib/stellar-web-auth"

export function getTransactionReplacements(uri: TransactionStellarUri, transaction: Transaction) {
  const sourceTargets: (number | "transaction")[] = []
  const hints = new Set<string>()
  const accountIds = new Set<string>()
  let sequenceId: string | undefined

  for (const { path, id, hint } of uri.getReplacements({ strict: true })) {
    if (path === "seqNum") {
      sequenceId = id
      continue
    }

    if (path === "sourceAccount") {
      sourceTargets.push("transaction")
    } else {
      const match = /^operations\[(0|[1-9]\d*)\]\.sourceAccount$/.exec(path)
      const index = match ? Number(match[1]) : -1
      if (index < 0 || index >= transaction.operations.length) {
        throw new Error(`Unsupported replacement target: ${path}`)
      }
      sourceTargets.push(index)
    }

    accountIds.add(id)
    if (hint) hints.add(hint)
  }

  if (sequenceId !== undefined && accountIds.has(sequenceId)) {
    throw new Error("Account and sequence replacements share an identifier")
  }

  return {
    sourceTargets,
    replaceTransactionSource: sourceTargets.includes("transaction"),
    replaceSequence: sequenceId !== undefined,
    hints: Array.from(hints)
  }
}

function applyTransactionReplacements(
  transaction: Transaction,
  sourceTargets: readonly (number | "transaction")[],
  publicKey: string,
  sequence?: string
): Transaction {
  if (!sourceTargets.length && sequence === undefined) return transaction

  const envelope = transaction.toEnvelope()
  const tx = envelope.switch() === xdr.EnvelopeType.envelopeTypeTxV0()
    ? envelope.v0().tx()
    : envelope.v1().tx()
  const rawKey = Keypair.fromPublicKey(publicKey).rawPublicKey()
  const source = xdr.MuxedAccount.keyTypeEd25519(rawKey)

  for (const target of sourceTargets) {
    if (target === "transaction") {
      if ("sourceAccountEd25519" in tx) tx.sourceAccountEd25519(rawKey)
      else tx.sourceAccount(source)
    } else {
      tx.operations()[target].sourceAccount(source)
    }
  }
  if (sequence !== undefined) tx.seqNum(xdr.Int64.fromString(sequence))

  return new Transaction(envelope, transaction.networkPassphrase)
}

export async function prepareTransactionRequest(
  transaction: Transaction,
  replacements: ReturnType<typeof getTransactionReplacements>,
  publicKey: string,
  getNewSequence: (source: string) => Promise<string>
): Promise<Transaction | null> {
  const { sourceTargets, replaceTransactionSource, replaceSequence } = replacements
  const isWebAuth = isStellarWebAuthTransaction(transaction)
  if (isWebAuth && replaceSequence) return null

  const needsSequence = replaceSequence || (replaceTransactionSource && !isWebAuth)
  const source = replaceTransactionSource ? publicKey : transaction.source
  const sequence = needsSequence ? await getNewSequence(source) : undefined
  const result = applyTransactionReplacements(transaction, sourceTargets, publicKey, sequence)

  // An existing signature covers the entire transaction body.
  return transaction.signatures.length && !result.hash().equals(transaction.hash()) ? null : result
}
