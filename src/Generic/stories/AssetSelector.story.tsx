import React from "react"
import { Asset } from "@stellar/stellar-sdk"
import AssetSelector from "../components/AssetSelector"
import { isCodeAmbiguous } from "../lib/stellar"
import { AccountData, BalanceLine, createEmptyAccountData } from "../lib/account"

const accountID = "GDOOMATUOJPLIQMQ4WWXBEWR5UMKJW65CFKJJW3LV7XZYIEQHZPDQCBI"
const issuerA = "GAP5LETOV6YIE62YAM56STDANPRDO7ZFDBGSNHJQIYGGKSMOZAHOOS2S"
const issuerB = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"

const createLine = (code: string, issuer: string, balance: string, sellingLiabilities = "0") =>
  ({
    asset_type: code.length > 4 ? "credit_alphanum12" : "credit_alphanum4",
    asset_code: code,
    asset_issuer: issuer,
    balance,
    buying_liabilities: "0",
    selling_liabilities: sellingLiabilities
  } as BalanceLine)

const createAccountData = (xlmBalance: string): AccountData => ({
  ...createEmptyAccountData(accountID),
  subentry_count: 6,
  balances: [
    createLine("LONGASSETWWW", issuerA, "922337203685.4775807"),
    createLine("USDC", issuerA, "100", "40"),
    createLine("USDC", issuerB, "7.25"),
    createLine("TINY", issuerA, "0.0000001"),
    createLine("EMPTY", issuerA, "0"),
    createLine("OWN", accountID, "0"),
    { asset_type: "native", balance: xlmBalance, buying_liabilities: "0", selling_liabilities: "1" } as BalanceLine
  ]
})

function Demo(props: { canReceive?: (asset: Asset) => boolean; xlmBalance: string }) {
  const [asset, setAsset] = React.useState<Asset | undefined>()
  const accountData = React.useMemo(() => createAccountData(props.xlmBalance), [props.xlmBalance])
  return (
    <AssetSelector
      accountData={accountData}
      canReceive={props.canReceive}
      disabledAssets={[new Asset("EMPTY", issuerA)]}
      onChange={setAsset}
      showIssuer={props.canReceive && (someAsset => isCodeAmbiguous(someAsset, accountData.balances))}
      showXLM
      testnet={false}
      value={asset}
    />
  )
}

export default { title: "AssetSelector" }

export const SpendableBalances = () => <Demo xlmBalance="10" />

const canReceive = (asset: Asset) => asset.isNative() || asset.getIssuer() === issuerB

export const RecipientWithFewTrustlines = () => <Demo canReceive={canReceive} xlmBalance="10" />

export const XLMBelowReserve = () => <Demo xlmBalance="2" />
