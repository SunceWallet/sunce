import { Horizon, Operation, Transaction } from "@stellar/stellar-sdk"
import {
  accountDataUpdates,
  offerUpdates,
  type OptimisticAccountUpdate,
  type OptimisticOfferUpdate
} from "../../lib/optimistic-updates"
import handleChangeTrust from "./change-trust"
import handleManageOffer from "./manage-offer"
import handleSetOptions from "./set-options"

export { accountDataUpdates, offerUpdates, OptimisticAccountUpdate, OptimisticOfferUpdate }

function ingestOperation(testnet: boolean, operation: Operation, transaction: Transaction) {
  if (operation.type === "changeTrust") {
    accountDataUpdates.addUpdates(handleChangeTrust(testnet, operation, transaction))
  } else if (operation.type === "setOptions") {
    accountDataUpdates.addUpdates(handleSetOptions(testnet, operation, transaction))
  } else if (operation.type === "manageBuyOffer" || operation.type === "manageSellOffer") {
    offerUpdates.addUpdates(handleManageOffer(testnet, operation, transaction))
  }
}

export function handleSubmittedTransaction(testnet: boolean, transaction: Transaction) {
  for (const operation of transaction.operations) {
    ingestOperation(testnet, operation, transaction)
  }
}

export function optimisticallyUpdateAccountData(
  testnet: boolean,
  accountData: Horizon.AccountResponse
): Horizon.AccountResponse {
  const optimisticUpdates = accountDataUpdates.getUpdates(testnet, accountData.account_id)
  return optimisticUpdates.reduce((updatedAccountData, update) => update.apply(updatedAccountData), accountData)
}

export function optimisticallyUpdateOffers(
  testnet: boolean,
  accountID: string,
  openOffers: Horizon.ServerApi.OfferRecord[]
): Horizon.ServerApi.OfferRecord[] {
  const optimisticUpdates = offerUpdates.getUpdates(testnet, accountID)
  const updated = optimisticUpdates.reduce((updatedOffers, update) => update.apply(updatedOffers), openOffers)
  return updated
}

export function removeStaleOptimisticUpdates(testnet: boolean, latestTransactionHashs: string[]) {
  accountDataUpdates.removeStaleUpdates(testnet, latestTransactionHashs)
  offerUpdates.removeStaleUpdates(testnet, latestTransactionHashs)
}
