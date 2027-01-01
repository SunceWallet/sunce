import BigNumber from "big.js"
import { TFunction } from "i18next"
import React from "react"
import { useTranslation } from "react-i18next"
import { Buffer } from "buffer"
import { Asset, Operation, Transaction, Networks } from "@stellar/stellar-sdk"
import { SingleBalance } from "~Account/components/AccountBalances"
import { useLiveAccountOffers } from "~Generic/hooks/stellar-subscriptions"
import { useAccountHomeDomainSafe } from "~Generic/hooks/stellar"
import { useIsSmallMobile } from "~Generic/hooks/userinterface"
import { AccountData } from "~Generic/lib/account"
import { formatBalance } from "~Generic/lib/balances"
import {
  stringifyAssetToReadableString,
  trustlineLimitEqualsUnlimited
} from "~Generic/lib/stellar"
import { AddressActionContext, CopyableAddress } from "~Generic/components/PublicKey"
import { getOfferAmounts } from "~Trading/lib/offer"
import { SummaryItem, SummaryDetailsField } from "./SummaryItem"
import { Account, AccountsContext } from "~App/contexts/accounts"
import PersonAdd from "@material-ui/icons/PersonAdd"
import { DialogsContext } from "~App/contexts/dialogs"
import { SavedAddressesContext } from "~App/contexts/savedAddresses"
import { PaymentSummary } from "~Generic/lib/paymentSummary"

const isUTF8 = (buffer: Buffer) => !buffer.toString("utf8").match(/[\x00-\x1F]/)

function someThresholdSet(operation: Operation.SetOptions) {
  return (
    typeof operation.lowThreshold === "number" ||
    typeof operation.medThreshold === "number" ||
    typeof operation.highThreshold === "number"
  )
}

function prettifyCamelcase(identifier: string) {
  const prettified = identifier.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)
  return prettified.charAt(0).toUpperCase() + prettified.substr(1)
}

function prettifyOperationObject(operation: Operation) {
  const operationPropNames = Object.keys(operation)
    .filter((key) => key !== "type")
    // Keeps 0, "" and false: a master weight of 0 disables the key
    .filter((propName) => (operation as any)[propName] != null)

  const operationDetailLines = operationPropNames.map(
    (propName) => `${prettifyCamelcase(propName)}: ${JSON.stringify((operation as any)[propName], null, 2)}`
  )
  return operationDetailLines.join("\n")
}

export function useOperationTitle() {
  const { t } = useTranslation()
  return function getOperationTitle(operation: Operation) {
    if (operation.type === "payment") {
      return t("operations.payment.title")
    } else if (operation.type === "pathPaymentStrictSend" || operation.type === "pathPaymentStrictReceive") {
      return t("operations.swap.title")
    } else if (operation.type === "createAccount") {
      return t("operations.create-account.title")
    } else if (operation.type === "manageBuyOffer") {
      const amount = BigNumber(operation.buyAmount)
      const offerId = operation.offerId

      return offerId === "0"
        ? t("operations.manage-buy-offer.title.create")
        : amount.eq(0)
          ? t("operations.manage-buy-offer.title.delete")
          : t("operations.manage-buy-offer.title.update")
    } else if (operation.type === "manageSellOffer") {
      const amount = BigNumber(operation.amount)
      const offerId = operation.offerId

      return offerId === "0"
        ? t("operations.manage-sell-offer.title.create")
        : amount.eq(0)
          ? t("operations.manage-sell-offer.title.delete")
          : t("operations.manage-sell-offer.title.update")
    } else if (operation.type === "accountMerge") {
      return t("operations.account-merge.title")
    } else if (operation.type === "changeTrust") {
      return BigNumber(operation.limit).eq(0)
        ? t("operations.change-trust.title.remove-asset")
        : t("operations.change-trust.title.add-asset")
    } else if (operation.type === "manageData") {
      return t("operations.manage-data.title")
    } else if (operation.type === "setOptions" && operation.signer && typeof operation.signer.weight === "number") {
      return operation.signer.weight > 0
        ? t("operations.set-options.add-signer.title")
        : t("operations.set-options.remove-signer.title")
    } else if (
      operation.type === "setOptions" &&
      operation.signer &&
      operation.signer.weight !== undefined &&
      Number(operation.signer.weight) > 0
    ) {
      return t("operations.set-options.add-signer.title")
    } else if (
      operation.type === "setOptions" &&
      operation.signer &&
      operation.signer.weight !== undefined &&
      Number(operation.signer.weight) === 0
    ) {
      return t("operations.set-options.remove-signer.title")
    } else if (operation.type === "setOptions" && someThresholdSet(operation)) {
      return t("operations.set-options.change-signature-setup.title")
    } else if (operation.type === "setOptions" && operation.masterWeight !== undefined) {
      return t("operations.set-options.set-master-key-weight.title")
    } else if (operation.type === "setOptions" && operation.homeDomain) {
      return t("operations.set-options.set-home-domain.title")
    } else if (operation.type === "setOptions" && operation.inflationDest) {
      return t("operations.set-options.set-inflation-destination.title")
    } else if (operation.type === "setOptions") {
      return t("operations.set-options.set-account-options.title")
    } else {
      return prettifyCamelcase(operation.type)
    }
  }
}

function Pre(props: { children: React.ReactNode }) {
  return <pre style={{ width: "100%", overflow: "hidden", fontFamily: "inherit", fontSize: 14 }}>{props.children}</pre>
}

interface OperationProps<Op extends Operation> {
  operation: Op
  hideHeading?: boolean
  style?: React.CSSProperties
  testnet: boolean
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
}

const isLocalAccount = (address: string, testnet: boolean, accounts: Account[]): boolean =>
  !!accounts.find((account) => account.publicKey === address && account.testnet === testnet)

type AddAddressButtonProps = {
  address: string
}

const AddAddressButton = React.memo((props: AddAddressButtonProps) => {
  const { openSavedAddresses } = React.useContext(DialogsContext)
  // A tap on the address opens its page there, which can save it too
  const isPastTransaction = Boolean(React.useContext(AddressActionContext))

  return isPastTransaction ? null : (
    <PersonAdd
      style={{ transform: "scale(-0.6, 0.6)", cursor: "pointer" }}
      onClick={() => openSavedAddresses({ address: props.address })}
    />
  )
})

function PaymentOperation(props: OperationProps<Operation.Payment>) {
  const { amount, asset, destination, source } = props.operation
  const { accounts } = React.useContext(AccountsContext)
  const { savedAddresses } = React.useContext(SavedAddressesContext)
  const { t } = useTranslation()

  const canBeAdded = React.useCallback(
    (address: string) => !isLocalAccount(address, props.testnet, accounts) && !savedAddresses[address],
    [accounts, props.testnet, savedAddresses]
  )

  return (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.payment.title")}>
      <SummaryDetailsField
        label={t("operations.payment.summary.amount")}
        value={<SingleBalance assetCode={asset.code} balance={String(amount)} untrimmed />}
      />
      <SummaryDetailsField
        label={t("operations.payment.summary.destination")}
        value={
          <>
            <CopyableAddress address={destination} testnet={props.testnet} variant="short" />
            {canBeAdded(destination) && <AddAddressButton address={destination} />}
          </>
        }
      />
      {source ? (
        <SummaryDetailsField
          label={t("operations.payment.summary.source")}
          value={
            <>
              <CopyableAddress address={source} testnet={props.testnet} variant="short" />
              {canBeAdded(source) && <AddAddressButton address={source} />}
            </>
          }
        />
      ) : null}
    </SummaryItem>
  )
}

function PathPaymentOperation(
  props: OperationProps<Operation.PathPaymentStrictSend | Operation.PathPaymentStrictReceive>
) {
  const { destination, path, source } = props.operation
  const { t } = useTranslation()
  const summarySendAmount = props.paymentSummary?.find((b) => b.asset.equals(props.operation.sendAsset))
  const summaryReceiveAmount = props.paymentSummary?.find((b) => b.asset.equals(props.operation.destAsset))
  const exactSummaryAvailable = Boolean(props.paymentSummary?.length && !props.paymentSummaryIsEstimated)
  const estimatedSummaryAvailable = Boolean(props.paymentSummary?.length && props.paymentSummaryIsEstimated)
  const receiveAmount =
    props.operation.type === "pathPaymentStrictSend"
      ? summaryReceiveAmount?.balanceChange.abs().toString() || props.operation.destMin
      : props.operation.destAmount
  const payAmount =
    props.operation.type === "pathPaymentStrictSend"
      ? props.operation.sendAmount
      : summarySendAmount?.balanceChange.abs().toString() || props.operation.sendMax
  const payLabel =
    props.operation.type === "pathPaymentStrictReceive" && estimatedSummaryAvailable
      ? t("operations.swap.summary.you-pay-about")
      : exactSummaryAvailable
        ? t("operations.swap.summary.you-paid")
        : t("operations.swap.summary.you-pay")
  const receiveLabel =
    props.operation.type === "pathPaymentStrictSend" && estimatedSummaryAvailable
      ? t("operations.swap.summary.you-receive-about")
      : exactSummaryAvailable
        ? t("operations.swap.summary.you-received")
        : t("operations.swap.summary.you-receive")
  const boundLabel =
    props.operation.type === "pathPaymentStrictSend"
      ? t("operations.swap.summary.minimum-received")
      : t("operations.swap.summary.maximum-paid")

  return (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.swap.title")}>
      <SummaryDetailsField
        label={payLabel}
        value={<SingleBalance assetCode={props.operation.sendAsset.code} balance={String(payAmount)} untrimmed />}
      />
      <SummaryDetailsField
        label={receiveLabel}
        value={<SingleBalance assetCode={props.operation.destAsset.code} balance={String(receiveAmount)} untrimmed />}
      />
      {exactSummaryAvailable ? null : (
        <SummaryDetailsField
          label={boundLabel}
          value={
            <SingleBalance
              assetCode={
                props.operation.type === "pathPaymentStrictSend"
                  ? props.operation.destAsset.code
                  : props.operation.sendAsset.code
              }
              balance={String(
                props.operation.type === "pathPaymentStrictSend" ? props.operation.destMin : props.operation.sendMax
              )}
              untrimmed
            />
          }
        />
      )}
      {path.length > 0 ? (
        <SummaryDetailsField
          fullWidth
          label={t("operations.swap.summary.route")}
          value={path.map(stringifyAssetToReadableString).join(" -> ")}
        />
      ) : null}
      <SummaryDetailsField
        label={t("operations.swap.summary.destination")}
        value={<CopyableAddress address={destination} testnet={props.testnet} variant="short" />}
      />
      {source ? (
        <SummaryDetailsField
          label={t("operations.swap.summary.source")}
          value={<CopyableAddress address={source} testnet={props.testnet} variant="short" />}
        />
      ) : null}
    </SummaryItem>
  )
}

function CreateAccountOperation(props: OperationProps<Operation.CreateAccount>) {
  const { startingBalance, destination, source } = props.operation
  const { t } = useTranslation()
  return (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.create-account.title")}>
      <SummaryDetailsField
        label={t("operations.create-account.summary.account")}
        value={<CopyableAddress address={destination} testnet={props.testnet} variant="short" />}
      />
      <SummaryDetailsField
        label={t("operations.create-account.summary.funding-amount")}
        value={<SingleBalance assetCode="XLM" balance={String(startingBalance)} untrimmed />}
      />
      {source ? (
        <SummaryDetailsField
          label={t("operations.create-account.summary.funding-account")}
          value={<CopyableAddress address={source} testnet={props.testnet} variant="short" />}
        />
      ) : null}
    </SummaryItem>
  )
}

function ChangeTrustOperation(props: OperationProps<Operation.ChangeTrust> & { testnet: boolean }) {
  const { t } = useTranslation()
  const homeDomain = useAccountHomeDomainSafe(
    props.operation.line.getAssetType() !== "liquidity_pool_shares"
      ? (props.operation.line as Asset).issuer
      : undefined,
    props.testnet
  )

  return BigNumber(props.operation.limit).eq(0) ? (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.change-trust.title.remove-asset")}>
      <SummaryDetailsField
        label={t("operations.change-trust.summary.asset")}
        value={stringifyAssetToReadableString(props.operation.line)}
      />
      {props.operation.line instanceof Asset && (
        <SummaryDetailsField
          label={t("operations.change-trust.summary.issued-by")}
          value={
            <CopyableAddress
              address={homeDomain || props.operation.line.issuer}
              testnet={props.testnet}
              variant="short"
            />
          }
        />
      )}
    </SummaryItem>
  ) : (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.change-trust.title.add-asset")}>
      <SummaryDetailsField label="Asset" value={stringifyAssetToReadableString(props.operation.line)} />
      {props.operation.line instanceof Asset && (
        <SummaryDetailsField
          label={t("operations.change-trust.summary.issued-by")}
          value={
            <CopyableAddress
              address={homeDomain || props.operation.line.issuer}
              testnet={props.testnet}
              variant="short"
            />
          }
        />
      )}
      {BigNumber(props.operation.limit).gt(900000000000) ? null : (
        <SummaryDetailsField
          label={t("operations.change-trust.summary.limit.label")}
          value={
            trustlineLimitEqualsUnlimited(props.operation.limit)
              ? t("operations.change-trust.summary.limit.value.unlimited")
              : t("operations.change-trust.summary.limit.value.limited-to", {
                  limit: props.operation.limit,
                  code: stringifyAssetToReadableString(props.operation.line)
                })
          }
        />
      )}
    </SummaryItem>
  )
}

export function OfferDetailsString(
  props: { amount: BigNumber; buying: Asset; price: BigNumber; selling: Asset },
  t: TFunction
) {
  const { amount, buying, price, selling } = props

  return t("operations.offer-details.string", {
    amount: formatBalance(amount.toString()),
    buyingCode: buying.code,
    sellingCode: selling.code,
    price: formatBalance(amount.mul(price).toString())
  })
}

interface ManageDataOperationProps {
  hideHeading?: boolean
  operation: Operation.ManageData
  style?: React.CSSProperties
  testnet: boolean
  transaction: Transaction
}

function ManageDataOperation(props: ManageDataOperationProps) {
  const { t } = useTranslation()

  const value = props.operation.value
    ? isUTF8(props.operation.value)
      ? props.operation.value.toString("utf8")
      : props.operation.value.toString("base64")
    : undefined

  return (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.manage-data.title")}>
      <SummaryDetailsField fullWidth label={props.operation.name} value={value} />
    </SummaryItem>
  )
}

interface OfferValueProps {
  assetCode: string
  previous?: BigNumber
  value: BigNumber
}

function OfferValue(props: OfferValueProps) {
  const balance = <SingleBalance assetCode={props.assetCode} balance={props.value} untrimmed />

  return props.previous && props.previous.toFixed(7) !== props.value.toFixed(7) ? (
    <span>
      <span style={{ opacity: 0.6 }}>{props.previous.round(7).toFixed()}</span>
      {" → "}
      {balance}
    </span>
  ) : (
    balance
  )
}

interface ManageOfferOperationProps {
  accountData: AccountData
  hideHeading?: boolean
  operation: Operation.ManageBuyOffer | Operation.ManageSellOffer
  style?: React.CSSProperties
  submitted: boolean
  testnet: boolean
}

function ManageOfferOperation(props: ManageOfferOperationProps) {
  const { buying, offerId, selling } = props.operation
  const getOperationTitle = useOperationTitle()
  const isTinyScreen = useIsSmallMobile()
  const { t } = useTranslation()

  const { offers } = useLiveAccountOffers(props.accountData.id, props.testnet)
  const offer = offers.find((someOffer) => String(someOffer.id) === String(offerId))

  const action = props.operation.type === "manageBuyOffer" ? "buy" : "sell"
  const amount = BigNumber(
    props.operation.type === "manageBuyOffer" ? props.operation.buyAmount : props.operation.amount
  )
  // props.operation.price is denoted in 1 unit of the asset that is bought (buy offer) or sold (sell offer)
  const price = BigNumber(props.operation.price)
  const openOffer = offer && getOfferAmounts(offer, action)

  // A deletion has no amounts of its own, so show those of the open offer
  const values =
    openOffer && amount.eq(0)
      ? openOffer
      : {
          buyAmount: action === "buy" ? amount : amount.mul(price),
          price,
          sellAmount: action === "buy" ? amount.mul(price) : amount
        }
  // Once submitted, the open offer is not the previous state of this update anymore
  const previous = props.submitted ? undefined : openOffer

  const buyField = (
    <SummaryDetailsField
      fullWidth={isTinyScreen}
      label={t("operations.manage-offer.summary.buy")}
      value={<OfferValue assetCode={buying.code} previous={previous?.buyAmount} value={values.buyAmount} />}
    />
  )
  const sellField = (
    <SummaryDetailsField
      fullWidth={isTinyScreen}
      label={t("operations.manage-offer.summary.sell")}
      value={<OfferValue assetCode={selling.code} previous={previous?.sellAmount} value={values.sellAmount} />}
    />
  )

  const [unitAsset, priceAsset] = action === "buy" ? [buying, selling] : [selling, buying]

  return (
    <SummaryItem heading={props.hideHeading ? undefined : getOperationTitle(props.operation)}>
      {action === "buy" ? buyField : sellField}
      {action === "buy" ? sellField : buyField}
      <SummaryDetailsField
        fullWidth={isTinyScreen}
        label={t("trading.trading-price.label", { unit: unitAsset.code })}
        value={<OfferValue assetCode={priceAsset.code} previous={previous?.price} value={values.price} />}
      />
      {/* Transactions created elsewhere can have a price of zero */}
      {values.price.gt(0) ? (
        <SummaryDetailsField
          fullWidth={isTinyScreen}
          label={t("trading.trading-price.label", { unit: priceAsset.code })}
          value={
            <OfferValue
              assetCode={unitAsset.code}
              previous={previous && BigNumber(1).div(previous.price)}
              value={BigNumber(1).div(values.price)}
            />
          }
        />
      ) : null}
    </SummaryItem>
  )
}

interface SetOptionsOperationProps {
  hideHeading?: boolean
  operation: Operation.SetOptions
  style?: React.CSSProperties
  transaction: Transaction
}

function SetOptionsOperation(props: SetOptionsOperationProps) {
  const { t } = useTranslation()
  const testnet = props.transaction.networkPassphrase === Networks.TESTNET

  // One operation can change several options at once. What is left in `otherOptions` is shown as it is
  const { highThreshold, inflationDest, lowThreshold, masterWeight, medThreshold, ...otherOptions } = props.operation
  const sections: { heading: string; fields: React.ReactNode }[] = []

  if (
    props.operation.signer &&
    "ed25519PublicKey" in props.operation.signer &&
    typeof props.operation.signer.weight === "number"
  ) {
    const { ed25519PublicKey, weight } = props.operation.signer
    const signer = <CopyableAddress address={String(ed25519PublicKey)} testnet={testnet} variant="short" />
    const account = (
      <CopyableAddress
        address={props.operation.source || props.transaction.source}
        testnet={testnet}
        variant="short"
      />
    )
    delete (otherOptions as Partial<Operation.SetOptions>).signer
    delete otherOptions.source

    sections.push(
      weight > 0
        ? {
            heading: t("operations.set-options.add-signer.title"),
            fields: (
              <>
                <SummaryDetailsField
                  label={t("operations.set-options.add-signer.summary.new-signer")}
                  value={signer}
                />
                <SummaryDetailsField
                  label={t("operations.set-options.add-signer.summary.key-weight")}
                  value={weight}
                />
                <SummaryDetailsField label={t("operations.set-options.add-signer.summary.account")} value={account} />
              </>
            )
          }
        : {
            heading: t("operations.set-options.remove-signer.title"),
            fields: (
              <>
                <SummaryDetailsField label={t("operations.set-options.remove-signer.summary.signer")} value={signer} />
                <SummaryDetailsField
                  label={t("operations.set-options.remove-signer.summary.account")}
                  value={account}
                />
              </>
            )
          }
    )
  }

  if (someThresholdSet(props.operation)) {
    sections.push({
      heading: t("operations.set-options.change-signature-setup.title"),
      fields:
        lowThreshold === medThreshold && medThreshold === highThreshold ? (
          <SummaryDetailsField
            fullWidth
            label={t("operations.set-options.change-signature-setup.summary.required-signatures")}
            value={lowThreshold}
          />
        ) : (
          <SummaryDetailsField
            fullWidth
            label={t("operations.set-options.change-signature-setup.summary.key-thresholds.label")}
            value={
              <Pre>
                {[
                  lowThreshold !== undefined &&
                    t("operations.set-options.change-signature-setup.summary.key-thresholds.value.low", {
                      threshold: lowThreshold
                    }),
                  medThreshold !== undefined &&
                    t("operations.set-options.change-signature-setup.summary.key-thresholds.value.medium", {
                      threshold: medThreshold
                    }),
                  highThreshold !== undefined &&
                    t("operations.set-options.change-signature-setup.summary.key-thresholds.value.high", {
                      threshold: highThreshold
                    })
                ]
                  .filter(Boolean)
                  .join("\n")}
              </Pre>
            }
          />
        )
    })
  }

  if (masterWeight !== undefined) {
    sections.push({
      heading: t("operations.set-options.set-master-key-weight.title"),
      fields: (
        <SummaryDetailsField
          fullWidth
          label={t("operations.set-options.add-signer.summary.key-weight")}
          value={masterWeight}
        />
      )
    })
  }

  if (inflationDest) {
    sections.push({
      heading: t("operations.set-options.set-inflation-destination.title"),
      fields: (
        <SummaryDetailsField
          fullWidth
          label={t("operations.set-options.set-inflation-destination.summary.new-destination")}
          value={<CopyableAddress address={inflationDest} testnet={testnet} variant="short" />}
        />
      )
    })
  }

  const otherOptionLines = prettifyOperationObject(otherOptions as Operation)
  const showOtherOptions = Boolean(otherOptionLines) || sections.length === 0
  // The title of the dialog only names one of the changes
  const hideHeading = props.hideHeading && sections.length === 1 && !showOtherOptions

  return (
    <>
      {sections.map(({ heading, fields }) => (
        <SummaryItem key={heading} heading={hideHeading ? undefined : heading}>
          {fields}
        </SummaryItem>
      ))}
      {showOtherOptions ? (
        <SummaryItem>
          <SummaryDetailsField
            fullWidth
            label={t("operations.set-options.set-account-options.title")}
            value={<Pre>{otherOptionLines}</Pre>}
          />
        </SummaryItem>
      ) : null}
    </>
  )
}

function AccountMergeAddressField(props: { address: string; label: string; testnet: boolean }) {
  const { accounts } = React.useContext(AccountsContext)
  const { savedAddresses } = React.useContext(SavedAddressesContext)
  const matches = accounts.filter(account => account.testnet === props.testnet && account.accountID === props.address)
  const name = matches.length === 1 ? matches[0].name : savedAddresses[props.address]?.label

  return (
    <SummaryDetailsField
      fullWidth
      label={props.label}
      helperText={name}
      value={<CopyableAddress address={props.address} testnet={props.testnet} variant="full" showRaw />}
    />
  )
}

function AccountMergeOperation(props: OperationProps<Operation.AccountMerge>) {
  const { destination, source } = props.operation
  const { t } = useTranslation()
  return (
    <SummaryItem heading={props.hideHeading ? undefined : t("operations.account-merge.title")}>
      {source && (
        <AccountMergeAddressField
          address={source}
          label={t("operations.account-merge.summary.account")}
          testnet={props.testnet}
        />
      )}
      <AccountMergeAddressField
        address={destination}
        label={t("operations.account-merge.summary.merge-into")}
        testnet={props.testnet}
      />
    </SummaryItem>
  )
}

function GenericOperation(props: { operation: Operation; style?: React.CSSProperties }) {
  const getOperationTitle = useOperationTitle()
  return (
    <SummaryItem>
      <SummaryDetailsField
        fullWidth
        label={getOperationTitle(props.operation)}
        value={<Pre>{prettifyOperationObject(props.operation)}</Pre>}
      />
    </SummaryItem>
  )
}

interface Props {
  accountData: AccountData
  paymentSummary?: PaymentSummary
  paymentSummaryIsEstimated?: boolean
  operation: Operation
  style?: React.CSSProperties
  submitted: boolean
  testnet: boolean
  transaction: Transaction
}

function OperationListItem(props: Props) {
  const hideHeading = props.transaction.operations.length === 1

  if (props.operation.type === "changeTrust") {
    return (
      <ChangeTrustOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        testnet={props.testnet}
      />
    )
  } else if (props.operation.type === "createAccount") {
    return (
      <CreateAccountOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        testnet={props.testnet}
      />
    )
  } else if (props.operation.type === "payment") {
    return (
      <PaymentOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        testnet={props.testnet}
      />
    )
  } else if (props.operation.type === "pathPaymentStrictSend" || props.operation.type === "pathPaymentStrictReceive") {
    return (
      <PathPaymentOperation
        hideHeading={hideHeading}
        operation={props.operation}
        paymentSummary={props.paymentSummary}
        paymentSummaryIsEstimated={props.paymentSummaryIsEstimated}
        style={props.style}
        testnet={props.testnet}
      />
    )
  } else if (props.operation.type === "manageData") {
    return (
      <ManageDataOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        testnet={props.testnet}
        transaction={props.transaction}
      />
    )
  } else if (props.operation.type === "manageBuyOffer" || props.operation.type === "manageSellOffer") {
    return (
      <ManageOfferOperation
        accountData={props.accountData}
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        submitted={props.submitted}
        testnet={props.testnet}
      />
    )
  } else if (props.operation.type === "setOptions") {
    return (
      <SetOptionsOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        transaction={props.transaction}
      />
    )
  } else if (props.operation.type === "accountMerge") {
    return (
      <AccountMergeOperation
        hideHeading={hideHeading}
        operation={props.operation}
        style={props.style}
        testnet={props.testnet}
      />
    )
  } else {
    return <GenericOperation operation={props.operation} style={props.style} />
  }
}

export default React.memo(OperationListItem)
