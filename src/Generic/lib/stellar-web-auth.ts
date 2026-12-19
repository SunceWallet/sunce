import { Transaction } from "@stellar/stellar-sdk"

export function getWebAuthServiceSource(transaction: Transaction) {
  if (transaction.operations.length === 1) return transaction.source

  return transaction.operations.find(
    operation =>
      operation.type === "manageData" &&
      operation.name === "web_auth_domain" &&
      operation.value?.length &&
      operation.source
  )?.source
}

export function isStellarWebAuthTransaction(transaction: Transaction) {
  const [auth] = transaction.operations

  return (
    transaction.sequence === "0" &&
    auth?.type === "manageData" &&
    /^\S+ auth$/i.test(auth.name) &&
    Boolean(auth.value?.length) &&
    transaction.operations.every(operation => operation.type === "manageData") &&
    Boolean(getWebAuthServiceSource(transaction))
  )
}
