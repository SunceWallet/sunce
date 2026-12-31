import React from "react"
import Async from "react-promise"
import {
  xdr,
  Account as StellarAccount,
  Asset,
  Memo,
  Networks,
  Operation,
  Horizon,
  TransactionBuilder
} from "@stellar/stellar-sdk"
import { TransactionReviewDialogBody } from "../components/TransactionReviewDialog"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { useWebAuth } from "~Generic/hooks/stellar"
import { BiometricCanceledError, BiometricResetError } from "~Generic/lib/errors"

const eurt = new Asset("EURT", "GAP5LETOV6YIE62YAM56STDANPRDO7ZFDBGSNHJQIYGGKSMOZAHOOS2S")
const testnetAccountID = "GBPBFWVBADSESGADWEGC7SGTHE3535FWK4BS6UW3WMHX26PHGIH5NF4W"

const doNothing = () => undefined

const accountStub: Account = {
  accountID: "GDOOMATUOJPLIQMQ4WWXBEWR5UMKJW65CFKJJW3LV7XZYIEQHZPDQCBI",
  id: "1",
  name: "Testnet account",
  publicKey: "GDOOMATUOJPLIQMQ4WWXBEWR5UMKJW65CFKJJW3LV7XZYIEQHZPDQCBI",
  requiresPassword: false,
  testnet: true,
  getPrivateKey() {
    throw Error("Just a mock.")
  },
  signTransaction() {
    throw Error("Just a mock.")
  }
}

function buildTransaction(
  account: StellarAccount,
  operations: xdr.Operation[],
  options?: Partial<TransactionBuilder.TransactionBuilderOptions>
) {
  const builder = new TransactionBuilder(account, { fee: "100", ...options })

  for (const operation of operations) {
    builder.addOperation(operation)
  }

  builder.setNetworkPassphrase(Networks.TESTNET)
  builder.setTimeout(60)
  return builder.build()
}

function createTestnetAccount() {
  return new StellarAccount(testnetAccountID, "123456789")
}

interface SampleWebAuthProps {
  accountID: string
  children: (promise: Promise<any>) => React.ReactNode
  issuerID: string
}

function SampleWebAuth(props: SampleWebAuthProps) {
  const WebAuth = useWebAuth()

  const promise = React.useMemo(
    () => {
      const horizon = new Horizon.Server("https://horizon.stellar.org")

      return (async () => {
        const account = await horizon.loadAccount(props.accountID)
        const webauthMetadata = await WebAuth.fetchWebAuthData(false, props.issuerID)

        const transaction = await WebAuth.fetchChallenge(
          webauthMetadata!.endpointURL,
          webauthMetadata!.signingKey,
          account.id,
          Networks.PUBLIC
        )
        return transaction
      })()
    },
    [WebAuth, props.accountID, props.issuerID]
  )

  return <>{props.children(promise)}</>
}

export default { title: "TransactionReviewDialog" }
export const Payment = () => {
  const promise = Promise.resolve(
    buildTransaction(createTestnetAccount(), [
      Operation.payment({
        amount: "1.5",
        asset: Asset.native(),
        destination: "GA2CZKBI2C55WHALSTNPG54FOQCLC6Y4EIATZEIJOXWQPSEGN4CWAXFT"
      })
    ])
  )

  return (
    <Async
      promise={promise}
      then={transaction => (
        <TransactionReviewDialogBody
          account={accountStub}
          onClose={doNothing}
          onSubmitTransaction={doNothing}
          showSubmissionProgress={false}
          transaction={transaction}
        />
      )}
      catch={error => <>{error.message}</>}
    />
  )
}
export const PaymentWithMemo = () => {
  const promise = Promise.resolve(
    buildTransaction(
      createTestnetAccount(),
      [
        Operation.payment({
          amount: "20",
          asset: Asset.native(),
          destination: "GA2CZKBI2C55WHALSTNPG54FOQCLC6Y4EIATZEIJOXWQPSEGN4CWAXFT"
        })
      ],
      { memo: Memo.text("Demo transaction") }
    )
  )

  return (
    <Async
      promise={promise}
      then={transaction => (
        <TransactionReviewDialogBody
          account={accountStub}
          onClose={doNothing}
          onSubmitTransaction={doNothing}
          showSubmissionProgress={false}
          transaction={transaction}
        />
      )}
      catch={error => <>{error.message}</>}
    />
  )
}
export const AccountCreationInflationDestination = () => {
  const promise = Promise.resolve(
    buildTransaction(createTestnetAccount(), [
      Operation.createAccount({
        startingBalance: "1.0",
        destination: "GA2CZKBI2C55WHALSTNPG54FOQCLC6Y4EIATZEIJOXWQPSEGN4CWAXFT"
      }),
      Operation.setOptions({
        inflationDest: "GCCD6AJOYZCUAQLX32ZJF2MKFFAUJ53PVCFQI3RHWKL3V47QYE2BNAUT"
      })
    ])
  )

  return (
    <Async
      promise={promise}
      then={transaction => (
        <TransactionReviewDialogBody
          account={accountStub}
          onClose={doNothing}
          onSubmitTransaction={doNothing}
          showSubmissionProgress={false}
          transaction={transaction}
        />
      )}
      catch={error => <>{error.message}</>}
    />
  )
}
export const CreateTrustline = () => {
  const promise = Promise.resolve(
    buildTransaction(createTestnetAccount(), [
      Operation.changeTrust({
        asset: eurt
      })
    ])
  )

  return (
    <Async
      promise={promise}
      then={transaction => (
        <TransactionReviewDialogBody
          account={accountStub}
          onClose={doNothing}
          onSubmitTransaction={doNothing}
          showSubmissionProgress={false}
          transaction={transaction}
        />
      )}
      catch={error => <>{error.message}</>}
    />
  )
}
export const StellarWebAuth = () => {
  return (
    <SampleWebAuth
      accountID="GDOOMATUOJPLIQMQ4WWXBEWR5UMKJW65CFKJJW3LV7XZYIEQHZPDQCBI"
      issuerID="GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5"
    >
      {promise => (
        <Async
          promise={promise}
          then={transaction => (
            <TransactionReviewDialogBody
              account={accountStub}
              onClose={doNothing}
              onSubmitTransaction={doNothing}
              showSubmissionProgress={false}
              transaction={transaction}
            />
          )}
          catch={error => <>{error.message}</>}
        />
      )}
    </SampleWebAuth>
  )
}
export const MergeAccount = () => {
  const promise = Promise.resolve(
    buildTransaction(createTestnetAccount(), [
      Operation.accountMerge({
        source: "GCCD6AJOYZCUAQLX32ZJF2MKFFAUJ53PVCFQI3RHWKL3V47QYE2BNAUT",
        destination: "GA2CZKBI2C55WHALSTNPG54FOQCLC6Y4EIATZEIJOXWQPSEGN4CWAXFT"
      })
    ])
  )

  return (
    <Async
      promise={promise}
      then={transaction => (
        <TransactionReviewDialogBody
          account={accountStub}
          onClose={doNothing}
          onSubmitTransaction={doNothing}
          showSubmissionProgress={false}
          transaction={transaction}
        />
      )}
      catch={error => <>{error.message}</>}
    />
  )
}

function BiometricsStory(props: { error: Error }) {
  const accounts = React.useContext(AccountsContext)
  const transaction = React.useMemo(
    () =>
      buildTransaction(createTestnetAccount(), [
        Operation.payment({
          amount: "1.5",
          asset: Asset.native(),
          destination: "GA2CZKBI2C55WHALSTNPG54FOQCLC6Y4EIATZEIJOXWQPSEGN4CWAXFT"
        })
      ]),
    []
  )
  return (
    <AccountsContext.Provider value={{ ...accounts, signWithBiometrics: () => Promise.reject(props.error) }}>
      <TransactionReviewDialogBody
        account={{ ...accountStub, biometricSigning: true, requiresPassword: true }}
        onClose={doNothing}
        onSubmitTransaction={doNothing}
        showSubmissionProgress={false}
        transaction={transaction}
      />
    </AccountsContext.Provider>
  )
}

/** Confirm acts like a canceled prompt */
export const Biometrics = () => <BiometricsStory error={BiometricCanceledError()} />
/** Confirm shows the screen after the fingerprints on the phone have changed */
export const BiometricsReset = () => <BiometricsStory error={BiometricResetError()} />
