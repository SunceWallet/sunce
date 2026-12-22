import { Account as StellarAccount, Networks, StrKey, TransactionBuilder } from "@stellar/stellar-sdk"
import { expect, test } from "vitest"
import type { Account } from "~App/contexts/accounts"
import { buildAccountMergeOperation, getAccountMergeDestinations } from "./account-merge"

const address = (byte: number) => StrKey.encodeEd25519PublicKey(Buffer.alloc(32, byte))
const account = (id: string, accountID: string, publicKey: string, testnet = true) =>
  ({ id, accountID, publicKey, testnet } as Account)

const signer = address(1)
const source = account("source", address(2), signer)
const shared = account("shared", address(3), signer)
const ordinary = account("ordinary", address(4), address(4))
const sameAccount = account("another-signer", source.accountID, address(5))
const otherNetwork = account("other-network", shared.accountID, signer, false)

test("offers other accounts on the same network, including those sharing a signer", () => {
  const destinations = getAccountMergeDestinations(source, [source, sameAccount, otherNetwork, shared, ordinary])
  expect(destinations).toEqual([shared, ordinary])
})

test.each([shared, ordinary])("merges into the account ID of the $id destination", destination => {
  const transaction = new TransactionBuilder(new StellarAccount(source.accountID, "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET
  })
    .addOperation(buildAccountMergeOperation(source, destination))
    .setTimeout(0)
    .build()

  const decoded = TransactionBuilder.fromXDR(transaction.toXDR(), Networks.TESTNET)
  expect(decoded.operations).toHaveLength(1)
  expect(decoded.operations[0]).toMatchObject({
    type: "accountMerge",
    source: source.accountID,
    destination: destination.accountID
  })
})
