import { Transaction } from "@stellar/stellar-sdk"

export function isStellarWebAuthTransaction(transaction: Transaction) {
  const [auth, serverDomain] = transaction.operations

  return (
    transaction.sequence === "0" &&
    transaction.operations.length <= 2 &&
    auth?.type === "manageData" &&
    /^\S+ auth$/i.test(auth.name) &&
    Boolean(auth.value?.length) &&
    (!serverDomain ||
      (serverDomain.type === "manageData" &&
        serverDomain.name === "web_auth_domain" &&
        Boolean(serverDomain.source && serverDomain.value?.length)))
  )
}
