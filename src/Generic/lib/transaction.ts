import {
  Account as StellarAccount,
  Asset,
  Horizon,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
  Transaction,
  xdr,
  Networks,
  StrKey
} from "@stellar/stellar-sdk"
import BigNumber from "big.js"
import { Account } from "~App/contexts/accounts"
import { workers } from "~Workers/worker-controller"
import { AccountData } from "./account"
import { isConfirmed } from "./confirmed-accounts"
import { UnconfirmedAccountError, WrongPasswordError, CustomError } from "./errors"
import { applyTimeout } from "./promise"
import { canReceiveAsset, getAllSources } from "./stellar"
import { getBaseAccountId } from "./stellar-address"
import { MultisigTransactionResponse } from "./multisig-service"
import { getPaymentSummary, isSentBy, PaymentSummary } from "./paymentSummary"
import { getAccountTransactionThreshold } from "./threshold"

/** in stroops */
const maximumFeeToSpend = 1_000_000

// Use a relatively high fee in case there will be a lot of traffic
// on the network later when the tx will be submitted to the network
export const multisigMinimumFee = 10_000

export function createCheapTxID(transaction: Transaction | Horizon.ServerApi.TransactionRecord): string {
  const source = "source" in transaction ? transaction.source : transaction.source_account
  const sequence = "sequence" in transaction ? transaction.sequence : transaction.source_account_sequence

  if (!source || !sequence) {
    throw CustomError(
      "BadTransactionError",
      `Bad transaction given. Expected a Transaction or TransactionRecord, but got: ${transaction}`,
      { transaction: transaction.hash.toString() }
    )
  }

  return `${source}:${sequence}`
}

function fail(message: string): never {
  throw Error(message)
}

export function hasSigned(
  transaction: Transaction,
  publicKey: string,
  signatureRequest?: MultisigTransactionResponse | null
) {
  const signedAdditionallyBy = signatureRequest?.signed_by || []

  return (
    signedAdditionallyBy.indexOf(publicKey) > -1 ||
    transaction.signatures.some(signature => {
      const hint = signature.hint()
      const keypair = Keypair.fromPublicKey(publicKey)

      return hint.equals(keypair.rawPublicKey().slice(-hint.byteLength))
    })
  )
}

function selectTransactionTimeout(accountData: Pick<AccountData, "signers">): number {
  // Don't forget that we must give the user enough time to enter their password and click ok
  return accountData.signers.length > 1 ? 30 * 24 * 60 * 60 : 90
}

interface TxBlueprint {
  memo?: Memo | null
  minTransactionFee?: number
  walletAccount: Account
}

export async function createTransaction(operations: xdr.Operation<any>[], options: TxBlueprint) {
  const { walletAccount } = options

  if (!isConfirmed(walletAccount.testnet, walletAccount.accountID)) {
    throw UnconfirmedAccountError()
  }
  const { netWorker } = await workers

  const [accountMetadata, { maxTime: now, minTime }] = await Promise.all([
    applyTimeout(netWorker.fetchAccountData(walletAccount.testnet, walletAccount.accountID, 10, true), 10000, () =>
      fail(`Fetching source account data timed out`)
    ),
    applyTimeout(netWorker.fetchTimebounds(walletAccount.testnet, 0), 10000, () =>
      fail(`Syncing time bounds with horizon timed out`)
    )
  ] as const)

  if (!accountMetadata) {
    throw Error(`Failed to query account from horizon server: ${walletAccount.publicKey}`)
  }

  const account = new StellarAccount(accountMetadata.id, accountMetadata.sequence)
  const networkPassphrase = walletAccount.testnet ? Networks.TESTNET : Networks.PUBLIC
  const txFee = Math.max(options.minTransactionFee || 0, maximumFeeToSpend)

  const builder = new TransactionBuilder(account, {
    fee: String(txFee),
    memo: options.memo || undefined,
    // From the signers that the server knows, as those on screen may be outdated
    timebounds: { minTime, maxTime: now + selectTransactionTimeout(accountMetadata) },
    networkPassphrase
  })

  for (const operation of operations) {
    builder.addOperation(operation)
  }

  const tx = builder.build()
  return tx
}

interface PaymentOperationBlueprint {
  amount: string
  asset: Asset
  destination: string
  testnet: boolean
}

interface PathPaymentOperationBlueprint {
  destination: string
  destinationAmount: string
  destinationAsset: Asset
  mode: "strict-send" | "strict-receive"
  path: Asset[]
  sendMax?: string
  sourceAmount: string
  sourceAsset: Asset
  destMin?: string
}

export async function createPaymentOperation(options: PaymentOperationBlueprint) {
  const { amount, asset, destination, testnet } = options
  const { netWorker } = await workers
  // Rejects if no server answers, which must not be mistaken for a missing account
  const destinationAccount = await netWorker.fetchAccountData(testnet, getBaseAccountId(destination), 10, true)
  // Hack to fix SatoshiPay horizons responding with status 200 and an empty object on non-existent accounts
  const destinationAccountExists = Boolean(destinationAccount?.id)

  if (!destinationAccountExists && !Asset.native().equals(options.asset)) {
    throw CustomError(
      "NonExistentDestinationError",
      `Cannot pay in ${asset.code}$, since the destination account does not exist yet. Account creations always need to be done via XLM.`,
      { assetCode: asset.code }
    )
  }
  // The network would reject it too, but only after signing, and it would still charge the fee
  if (!canReceiveAsset(destinationAccount, asset)) {
    throw CustomError("AssetNotAcceptedError", `The recipient cannot receive ${asset.code} from this issuer.`, {
      assetCode: asset.code
    })
  }

  const operation = destinationAccountExists
    ? Operation.payment({ destination, amount, asset })
    : Operation.createAccount({ destination: getBaseAccountId(destination), startingBalance: amount }) // CreateAccount operation cannot set destination to muxed account

  return operation as xdr.Operation<Operation.CreateAccount | Operation.Payment>
}

export function createPathPaymentOperation(options: PathPaymentOperationBlueprint) {
  return (options.mode === "strict-send"
    ? Operation.pathPaymentStrictSend(({
        sendAsset: options.sourceAsset,
        sendAmount: options.sourceAmount,
        destination: options.destination,
        destAsset: options.destinationAsset,
        destMin: options.destMin || options.destinationAmount,
        path: options.path
      } as any))
    : Operation.pathPaymentStrictReceive(({
        sendAsset: options.sourceAsset,
        sendMax: options.sendMax || options.sourceAmount,
        destination: options.destination,
        destAsset: options.destinationAsset,
        destAmount: options.destinationAmount,
        path: options.path
      } as any))) as xdr.Operation<Operation.PathPaymentStrictSend | Operation.PathPaymentStrictReceive>
}

export async function signTransaction(transaction: Transaction, walletAccount: Account, password: string | null) {
  if (walletAccount.requiresPassword && !password) {
    throw WrongPasswordError()
  }

  const signedTransaction = walletAccount.signTransaction(transaction, password)
  return signedTransaction
}

/** Its state after it was created by this transaction, or `undefined` if it is not */
function getCreatedAccount(transaction: Transaction, accountID: string) {
  const isCreated = transaction.operations.some(
    operation => operation.type === "createAccount" && operation.destination === accountID
  )
  return isCreated
    ? {
        account_id: accountID,
        signers: [{ key: accountID, weight: 1 }],
        thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 }
      }
    : undefined
}

/** Whether the signatures of the transaction are not enough for all accounts it acts for */
export async function requiresRemoteSignatures(testnet: boolean, transaction: Transaction, walletPublicKey: string) {
  const { netWorker } = await workers
  const hash = transaction.hash()

  const accounts = await Promise.all(
    getAllSources(transaction).map(async source => {
      const accountID = getBaseAccountId(source)
      const account = await netWorker.fetchAccountData(testnet, accountID, undefined, true)
      const accountOrCreated = account?.id ? account : getCreatedAccount(transaction, accountID)
      if (!accountOrCreated) {
        throw Error(`Could not fetch account metadata from horizon server: ${accountID}`)
      }
      return accountOrCreated
    })
  )

  // The service only accepts signers, so the network has to answer
  if (!accounts.some(({ signers }) => signers.some(({ key, weight }) => key === walletPublicKey && weight > 0))) {
    return false
  }

  // shortcut: other signers, such as hash(x), count as missing. Add them once the app can sign with them
  const isSignedBy = (key: string) =>
    StrKey.isValidEd25519PublicKey(key) &&
    transaction.signatures.some(signature => Keypair.fromPublicKey(key).verify(hash, signature.signature()))

  return accounts.some(account => {
    const weight = account.signers
      .filter(signer => isSignedBy(signer.key))
      .reduce((sum, signer) => sum + signer.weight, 0)
    // The network wants a signature even if the threshold is 0
    return weight < Math.max(1, getAccountTransactionThreshold(account, transaction))
  })
}

/**
 * Checks remotely created transactions for potentially malicious content.
 *
 * Will return `true` if the transaction was created by an account not managed
 * by our local wallet, but containing operations that affect a locally
 * managed account (like sending funds from that local account).
 */
export function isPotentiallyDangerousTransaction(transaction: Transaction, trustedPublicKeys: string[]) {
  // check if there is a source account that is not trusted
  const dangerous = getAllSources(transaction).some(source => trustedPublicKeys.indexOf(source) === -1)
  return dangerous
}

export function isStellarWebAuthTransaction(transaction: Transaction) {
  const firstOperation = transaction.operations[0]

  return (
    String(transaction.sequence) === "0" &&
    firstOperation &&
    firstOperation.type === "manageData" &&
    firstOperation.name.match(/ auth$/i)
  )
}

/** Creates or claims claimable balances and nothing else, and was not sent by this account. Most of them are spam */
export function isForeignClaimableBalance(tx: Transaction, account: Pick<Account, "accountID">) {
  return tx.operations.every(
    operation =>
      (operation.type === "createClaimableBalance" || operation.type === "claimClaimableBalance") &&
      !isSentBy(account.accountID, operation, tx)
  )
}

export const DUST_THRESHOLD = BigNumber(0.01)

/** `exactAmounts` as in the history. The envelope only has a limit for some of them */
export function isDustTransaction(
  tx: Transaction,
  account: Pick<Account, "accountID">,
  exactAmounts: PaymentSummary = []
) {
  const paymentSummary = getPaymentSummary(account.accountID, tx)

  // not a payment
  if (paymentSummary.length === 0) return false

  // payment to self
  if (paymentSummary.every(payment => payment.publicKeys.every(pubkey => pubkey === account.accountID))) return false

  // native payment with dust amount
  return (exactAmounts.length > 0 ? exactAmounts : paymentSummary).every(
    ({ asset, balanceChange }) => asset.getCode() === "XLM" && balanceChange.abs().lte(DUST_THRESHOLD)
  )
}
