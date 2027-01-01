import { matchesRoute } from "~Generic/lib/routes"

export const allAccounts = () => "/"
export const account = (accountID: string) => `/account/${accountID}`
export const accountSettings = (accountID: string) => `/account/${accountID}/settings`
export const assetDetails = (accountID: string, assetID: string) => `/account/${accountID}/balances/${assetID}`
export const balanceDetails = (accountID: string) => `/account/${accountID}/balances`
export const changeAccountPassword = (accountID: string) => `/account/${accountID}/settings/password`
export const createAccount = (testnet: boolean) => `/account/create/${testnet ? "testnet" : "mainnet"}`
export const createPayment = (accountID: string, preselectedAsset?: string) => `/account/${accountID}/send${preselectedAsset ? `/${preselectedAsset}` : ''}`
export const deleteAccount = (accountID: string) => `/account/${accountID}/settings/delete`
export const depositAsset = (accountID: string) => `/account/${accountID}/deposit`
export const dataEntries = (accountID: string) => `/account/${accountID}/data-entries`
export const exportSecretKey = (accountID: string) => `/account/${accountID}/settings/export`
export const hiddenSenders = (accountID: string) => `/account/${accountID}/hidden-senders`
export const importAccount = (testnet: boolean) => `/account/import/${testnet ? "testnet" : "mainnet"}`
export const joinSharedAccount = (testnet: boolean) => `/account/join/${testnet ? "testnet" : "mainnet"}`
export const manageAccountAssets = (accountID: string) => `/account/${accountID}/balances/manage`
export const manageAccountSigners = (accountID: string) => `/account/${accountID}/settings/signers`
export const manageAccountSignersDetails = (accountID: string) => `/account/${accountID}/settings/signers/details`
export const manageApiServer = () => "/settings/api-server"
export const manageTrustedServices = () => "/settings/trusted-services"
export const manageWalletConnect = () => "/settings/wallet-connect"
export const savedAddresses = (accountID: string) => `/account/${accountID}/saved-addresses`
export const savedAddressesExport = () => "/settings/saved-addresses"
export const newAccount = (testnet: boolean) => `/account/new/${testnet ? "testnet" : "mainnet"}`
export const purchaseLumens = (accountID: string) => `/account/${accountID}/purchase`
export const receivePayment = (accountID: string) => `/account/${accountID}/receive`
export const settings = () => "/settings"
export const signTransaction = (accountID: string) => `/account/${accountID}/sign-transaction`
export const withdrawAsset = (accountID: string) => `/account/${accountID}/withdraw`
export const showTransaction = (accountID: string, transactionHash: string) =>
  `/account/${accountID}/tx/${transactionHash}`

/** The page of another account. `from` is where it was opened, without the account, as `closeAddressPage` takes it */
export const addressPage = (accountID: string, address: string, from: string) =>
  `${account(accountID)}?${new URLSearchParams({ with: address, from })}`

/** Where closing the page of another account leads to, which is never out of the account that is open */
export function closeAddressPage(accountID: string, search: string) {
  const from = new URLSearchParams(search).get("from") || ""
  const [, transactionHash] = from.match(/^tx\/(\w+)$/) || []

  if (transactionHash) return showTransaction(accountID, transactionHash)
  return from === "saved-addresses" ? savedAddresses(accountID) : account(accountID)
}

export type TradeMethod = "buy" | "sell" | "swap" | "orders"

export const tradeAsset = (accountID: string, method?: TradeMethod, preselectedAsset?: string) => {
  return [`/account/${accountID}/trade`, method || "", preselectedAsset || ""].filter(fragment => !!fragment).join("/")
}

/** The page that the back button of Android and the arrow in the header lead to, if no dialog is open */
export function routeUp(currentPath: string, search = "") {
  const match = currentPath.match(/^\/account\/([^\/]+)\/.+/)
  const accountID = match ? match[1] : undefined
  // The account from which WalletConnect was opened
  const returnToAccount = new URLSearchParams(search).get("account")

  if (currentPath === "/") {
    return "/"
  } else if (currentPath.match(/^\/account\/new\//)) {
    return "/"
  } else if (currentPath.match(/^\/account\/(create|import|join)\//)) {
    const testnet = Boolean(currentPath.match(/\/testnet/))
    return newAccount(testnet)
  } else if (returnToAccount && matchesRoute(currentPath, manageWalletConnect())) {
    return account(returnToAccount)
  } else if (matchesRoute(currentPath, "/settings/*", false)) {
    return settings()
  } else if (accountID && matchesRoute(currentPath, manageAccountSigners("*") + "/*", false)) {
    return manageAccountSigners(accountID)
  } else if (accountID && matchesRoute(currentPath, "/account/*/settings/*", false)) {
    return accountSettings(accountID)
  } else if (accountID && matchesRoute(currentPath, "/account/*/*", false)) {
    return account(accountID)
  } else {
    return "/"
  }
}
