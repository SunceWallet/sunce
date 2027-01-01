import BigNumber from "big.js"
import React from "react"
import { useTranslation } from "react-i18next"
import { Asset, Networks, Operation, Transaction } from "@stellar/stellar-sdk"
import Collapse from "@material-ui/core/Collapse"
import List from "@material-ui/core/List"
import ListItem from "@material-ui/core/ListItem"
import ListItemIcon from "@material-ui/core/ListItemIcon"
import ListItemText from "@material-ui/core/ListItemText"
import ListSubheader from "@material-ui/core/ListSubheader"
import Typography from "@material-ui/core/Typography"
import { makeStyles } from "@material-ui/core/styles"
import AddIcon from "@material-ui/icons/Add"
import CallMadeIcon from "@material-ui/icons/CallMade"
import CallReceivedIcon from "@material-ui/icons/CallReceived"
import ExpandLessIcon from "@material-ui/icons/ExpandLess"
import ExpandMoreIcon from "@material-ui/icons/ExpandMore"
import RemoveIcon from "@material-ui/icons/Remove"
import SettingsIcon from "@material-ui/icons/Settings"
import SwapHorizIcon from "@material-ui/icons/SwapHoriz"
import { Account } from "~App/contexts/accounts"
import { SettingsContext } from "~App/contexts/settings"
import * as routes from "~App/routes"
import { useIsMobile, useRouter } from "~Generic/hooks/userinterface"
import { useForceRerender } from "~Generic/hooks/util"
import { DecodedTransactionResponse, HistoryRow } from "~Generic/hooks/_caches"
import { getPaymentSummary, OrderFill, PaymentSummary } from "~Generic/lib/paymentSummary"
import { breakpoints } from "~App/theme"
import { ActionButton } from "~Generic/components/DialogActions"
import { InlineErrorBoundary } from "~Generic/components/ErrorBoundaries"
import { AddressActionContext, PublicKey } from "~Generic/components/PublicKey"
import { formatBalance } from "~Generic/lib/balances"
import { matchesRoute } from "~Generic/lib/routes"
import { isValidAccountAddress } from "~Generic/lib/stellar-address"
import { stringifyAsset, stringifyAssetToReadableString } from "~Generic/lib/stellar"
import MemoMessage from "~Transaction/components/MemoMessage"
import TransactionReviewDialog from "~TransactionReview/components/TransactionReviewDialog"
import { useOperationTitle } from "~TransactionReview/components/Operations"
import { getOpenAddress, hasAddressPage } from "../lib/addressPage"
import { getDayText, getRowTimeText, isToday } from "../lib/historyTime"
import { getFillPriceText, groupOrderFills, OrderFillGroup } from "../lib/orderFillGroups"

const dedupe = <T extends any>(array: T[]): T[] => Array.from(new Set(array))
const doNothing = () => undefined

function EntryAnimation(props: { children: React.ReactNode; animate: boolean }) {
  return props.animate ? (
    <Collapse appear enter={false} in timeout={{ enter: 1000 }}>
      {props.children}
    </Collapse>
  ) : (
    <React.Fragment>{props.children}</React.Fragment>
  )
}

function OfferDescription(props: {
  amount: BigNumber
  buying: Asset
  offerId: string
  price: BigNumber
  selling: Asset
  type: Operation.ManageBuyOffer["type"] | Operation.ManageSellOffer["type"]
}) {
  const { amount, buying, offerId, price, selling } = props
  const { t } = useTranslation()
  let prefix: string

  if (offerId === "0") {
    prefix = `${t("account.transactions.transaction-list.offer-description.prefix.default")}: `
  } else if (amount.eq(0)) {
    prefix = `${t("account.transactions.transaction-list.offer-description.prefix.cancel")}: `
  } else {
    prefix = `${t("account.transactions.transaction-list.offer-description.prefix.update")}: `
  }

  return (
    <>
      {prefix}
      {props.type === "manageBuyOffer"
        ? t(
            "account.transactions.transaction-list.offer-description.buy",
            `Buy ${amount.eq(0) ? "" : formatBalance(amount.toString())} ${buying.code} for ${
              amount.eq(0) ? "" : formatBalance(amount.mul(price).toString())
            } ${selling.code}`,
            {
              buyingAmount: amount.eq(0) ? "" : formatBalance(amount.toString()),
              buyingCode: buying.code,
              sellingAmount: amount.eq(0) ? "" : formatBalance(amount.mul(price).toString()),
              sellingCode: selling.code
            }
          )
        : t(
            "account.transactions.transaction-list.offer-description.sell",
            `Sell ${amount.eq(0) ? "" : formatBalance(amount.toString())} ${selling.code} for ${
              amount.eq(0) ? "" : formatBalance(amount.mul(price).toString())
            } ${buying.code}`,
            {
              buyingAmount: amount.eq(0) ? "" : formatBalance(amount.mul(price).toString()),
              buyingCode: buying.code,
              sellingAmount: amount.eq(0) ? "" : formatBalance(amount.toString()),
              sellingCode: selling.code
            }
          )}
    </>
  )
}

function RemotePublicKeys(props: { publicKeys: string[]; short?: boolean; testnet: boolean }) {
  const { t } = useTranslation()
  if (props.publicKeys.length === 0) {
    return <>-</>
  } else if (props.publicKeys.length === 1) {
    return (
      <PublicKey publicKey={props.publicKeys[0]} testnet={props.testnet} variant={props.short ? "short" : "full"} />
    )
  } else {
    return (
      <>
        <PublicKey publicKey={props.publicKeys[0]} testnet={props.testnet} variant="short" />{" "}
        <i>
          + {props.publicKeys.length - 1} {t("account.transactions.transaction-list.item.remote-public-keys.more")}
        </i>
      </>
    )
  }
}

const TIME_REFRESH_INTERVAL = 30_000

const Time = React.memo(function Time(props: { showDate?: boolean; time: string }) {
  const forceRerender = useForceRerender()
  const { t } = useTranslation()
  const now = Date.now()
  const isRelative = isToday(props.time, now)

  React.useEffect(() => {
    if (isRelative) {
      const timer = setInterval(forceRerender, TIME_REFRESH_INTERVAL)
      return () => clearInterval(timer)
    }
  }, [forceRerender, isRelative])

  return <span style={{ whiteSpace: "nowrap" }}>{getRowTimeText(props.time, now, Boolean(props.showDate), t)}</span>
})

function TransactionIcon(props: { paymentSummary: PaymentSummary; transaction: Transaction }) {
  if (
    props.transaction.operations.length === 1 &&
    ["manageBuyOffer", "manageSellOffer"].includes(props.transaction.operations[0].type)
  ) {
    return <SwapHorizIcon />
  } else if (props.transaction.operations.length === 1 && props.transaction.operations[0].type === "changeTrust") {
    return BigNumber(props.transaction.operations[0].limit).eq(0) ? <RemoveIcon /> : <AddIcon />
  } else if (props.transaction.operations.every((operation) => operation.type === "accountMerge")) {
    return <CallReceivedIcon />
  } else if (props.paymentSummary.length === 0) {
    return <SettingsIcon />
  } else if (props.paymentSummary.every((summaryItem) => summaryItem.balanceChange.gt(0))) {
    return <CallReceivedIcon />
  } else if (props.paymentSummary.every((summaryItem) => summaryItem.balanceChange.lt(0))) {
    return <CallMadeIcon />
  } else {
    return <SwapHorizIcon />
  }
}

interface TitleTextProps {
  accountID: string
  alwaysShowSource?: boolean
  createdAt: string
  paymentSummary: PaymentSummary
  style?: React.CSSProperties
  showDate?: boolean
  showMemo: boolean
  transaction: Transaction
}

// TODO: Re-use code of transaction summary operation heading
// tslint:disable-next-line no-shadowed-variable
const TransactionItemText = React.memo(function TransactionItemText(props: TitleTextProps) {
  const getOperationTitle = useOperationTitle()
  const { t } = useTranslation()
  const remotePublicKeys = dedupe(props.paymentSummary.flatMap((summaryItem) => summaryItem.publicKeys))

  const testnet = props.transaction.networkPassphrase === Networks.TESTNET

  const secondary = React.useMemo(
    () => (
      <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>
        <Time showDate={props.showDate} time={props.createdAt} />
        {props.showMemo && props.transaction.memo.type !== "none" ? (
          <>
            &nbsp;&nbsp;|&nbsp;&nbsp;
            <MemoMessage
              prefix={<>{t("account.transactions.transaction-list.item.memo")}:&nbsp;</>}
              memo={props.transaction.memo}
            />
          </>
        ) : null}
      </span>
    ),
    [props.createdAt, props.showDate, props.showMemo, props.transaction, t]
  )

  if (remotePublicKeys.length > 0 && props.paymentSummary.every((summaryItem) => summaryItem.balanceChange.gt(0))) {
    return (
      <ListItemText
        primary={
          <span>
            {t("account.transactions.transaction-list.item.from")}&nbsp;
            <RemotePublicKeys publicKeys={remotePublicKeys} short testnet={testnet} />
          </span>
        }
        primaryTypographyProps={{ style: props.style }}
        secondary={secondary}
        style={props.style}
      />
    )
  } else if (
    remotePublicKeys.length > 0 &&
    props.paymentSummary.every((summaryItem) => summaryItem.balanceChange.lt(0))
  ) {
    return (
      <ListItemText
        primary={
          <span>
            {t("account.transactions.transaction-list.item.to")}&nbsp;
            <RemotePublicKeys publicKeys={remotePublicKeys} short testnet={testnet} />
            {props.alwaysShowSource ? (
              <span>
                &nbsp;{t("account.transactions.transaction-list.item.from")}&nbsp;
                <PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />{" "}
              </span>
            ) : null}
          </span>
        }
        primaryTypographyProps={{ style: props.style }}
        secondary={secondary}
        style={props.style}
      />
    )
  } else if (props.transaction.operations.length === 1 && props.transaction.operations[0].type === "changeTrust") {
    const operation = props.transaction.operations[0] as Operation.ChangeTrust

    return BigNumber(operation.limit).eq(0) ? (
      <ListItemText
        primary={
          <span>
            {t(
              "account.transactions.transaction-list.item.trust.remove-trust",
              `Remove trust in asset ${stringifyAssetToReadableString(operation.line)}`,
              { asset: stringifyAssetToReadableString(operation.line) }
            )}
            {props.alwaysShowSource ? (
              <>
                {" "}
                (<PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />)
              </>
            ) : null}
          </span>
        }
        primaryTypographyProps={{ style: props.style }}
        secondary={secondary}
        style={props.style}
      />
    ) : (
      <ListItemText
        primary={
          <span>
            {t(
              "account.transactions.transaction-list.item.trust.add-trust",
              `Trust asset ${stringifyAssetToReadableString(operation.line)}`,
              {
                asset: stringifyAssetToReadableString(operation.line)
              }
            )}
            {props.alwaysShowSource ? (
              <>
                {" "}
                (<PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />)
              </>
            ) : null}
          </span>
        }
        primaryTypographyProps={{ style: props.style }}
        secondary={secondary}
        style={props.style}
      />
    )
  } else if (
    props.transaction.operations.length === 1 &&
    ["manageBuyOffer", "manageSellOffer"].includes(props.transaction.operations[0].type)
  ) {
    const operation = props.transaction.operations[0] as Operation.ManageBuyOffer | Operation.ManageSellOffer
    const amount = BigNumber(operation.type === "manageBuyOffer" ? operation.buyAmount : operation.amount)

    if (String(operation.offerId) === "0") {
      // Create offer
      return (
        <ListItemText
          primary={
            <span>
              <OfferDescription {...operation} amount={amount} price={BigNumber(operation.price)} />
              {props.alwaysShowSource ? (
                <>
                  {" "}
                  (<PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />)
                </>
              ) : null}
            </span>
          }
          primaryTypographyProps={{ style: props.style }}
          secondary={secondary}
          style={props.style}
        />
      )
    } else if (amount.eq(0)) {
      // Delete offer
      return (
        <ListItemText
          primary={
            <span>
              <OfferDescription {...operation} amount={BigNumber(0)} price={BigNumber(operation.price)} />
              {props.alwaysShowSource ? (
                <>
                  {" "}
                  (<PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />)
                </>
              ) : null}
            </span>
          }
          primaryTypographyProps={{ style: props.style }}
          secondary={secondary}
          style={props.style}
        />
      )
    } else {
      // Update offer
      return (
        <ListItemText
          primary={
            <span>
              <OfferDescription {...operation} amount={amount} price={BigNumber(operation.price)} />
              {props.alwaysShowSource ? (
                <>
                  {" "}
                  (<PublicKey publicKey={props.accountID} testnet={testnet} variant="short" />)
                </>
              ) : null}
            </span>
          }
          primaryTypographyProps={{ style: props.style }}
          secondary={secondary}
          style={props.style}
        />
      )
    }
  } else {
    const formattedOperations = props.transaction.operations.map(getOperationTitle)
    return (
      <ListItemText
        primary={<span>{dedupe(formattedOperations).join(", ")}</span>}
        primaryTypographyProps={{ style: props.style }}
        secondary={secondary}
        style={props.style}
      />
    )
  }
})

function TransactionListBalanceChange(props: {
  assetCode: string
  balanceChange: BigNumber
  style?: React.CSSProperties
}) {
  const balance = props.balanceChange
  const absoluteBalance = balance.abs()
  const formattingOptions = absoluteBalance.eq(0)
    ? { maximumDecimals: 0, minimumDecimals: 0 }
    : absoluteBalance.gt(0) && absoluteBalance.lt(0.0001)
      ? { maximumDecimals: 7, minimumDecimals: 7 }
      : absoluteBalance.lt(1000)
        ? { maximumDecimals: 4, minimumDecimals: 0 }
        : { maximumDecimals: 0, minimumDecimals: 0 }
  const [integerPart, decimalPart = ""] = formatBalance(absoluteBalance, formattingOptions).split(".")

  return (
    <>
      <span style={{ fontWeight: 300, textAlign: "right", whiteSpace: "nowrap", ...props.style }}>
        {balance.lt(0) ? <span>-&nbsp;</span> : null}
        {integerPart}
        <span style={{ opacity: 0.8 }}>{decimalPart ? "." + decimalPart : ""}</span>
      </span>
      <span style={{ fontWeight: "bold", textAlign: "left", whiteSpace: "nowrap", ...props.style }}>
        {props.assetCode}
      </span>
    </>
  )
}

function TransactionListBalanceChangeGrid(props: { balanceChanges: PaymentSummary }) {
  const isSmallScreen = useIsMobile()
  const orderedBalanceChanges = props.balanceChanges
    .filter((balanceChange) => balanceChange.balanceChange.lt(0))
    .concat(props.balanceChanges.filter((balanceChange) => !balanceChange.balanceChange.lt(0)))

  return (
    <span
      style={{
        alignItems: "baseline",
        columnGap: "0.4em",
        display: "grid",
        gridTemplateColumns: "auto auto",
        justifyContent: "end"
      }}
    >
      {orderedBalanceChanges.map((balanceChange) => (
        <React.Fragment key={stringifyAsset(balanceChange.asset)}>
          <TransactionListBalanceChange
            assetCode={balanceChange.asset.getCode()}
            balanceChange={balanceChange.selfPaymentAmount || balanceChange.balanceChange}
            style={isSmallScreen ? { fontSize: "1rem" } : { fontSize: "1.4rem" }}
          />
        </React.Fragment>
      ))}
    </span>
  )
}

const getTitleStyle = (isSmallScreen: boolean): React.CSSProperties => ({
  fontSize: isSmallScreen ? "0.8rem" : undefined,
  fontWeight: "bold",
  overflow: "hidden",
  paddingRight: 0,
  textOverflow: "ellipsis"
})

interface TransactionListItemProps {
  accountID: string
  alwaysShowSource?: boolean
  className?: string
  createdAt: string
  exactPaymentSummary?: PaymentSummary
  icon?: React.ReactElement<any>
  onOpenTransaction?: (transactionHash: string) => void
  /** For lists without a heading for each day */
  showDate?: boolean
  style?: React.CSSProperties
  transaction: Transaction
}

export const TransactionListItem = React.memo(function TransactionListItem(props: TransactionListItemProps) {
  const { hideMemos } = React.useContext(SettingsContext)
  const isSmallScreen = useIsMobile()

  const { transaction, onOpenTransaction } = props

  const paymentSummary = props.exactPaymentSummary || getPaymentSummary(props.accountID, transaction)
  const onOpen = onOpenTransaction ? () => onOpenTransaction(transaction.hash().toString("hex")) : undefined

  return (
    <ListItem button={Boolean(onOpen) as any} className={props.className || ""} onClick={onOpen} style={props.style}>
      <ListItemIcon style={{ marginRight: isSmallScreen ? 0 : undefined }}>
        {props.icon || <TransactionIcon paymentSummary={paymentSummary} transaction={transaction} />}
      </ListItemIcon>
      <TransactionItemText
        accountID={props.accountID}
        alwaysShowSource={props.alwaysShowSource}
        createdAt={props.createdAt}
        paymentSummary={paymentSummary}
        showDate={props.showDate}
        showMemo={!hideMemos}
        style={getTitleStyle(isSmallScreen)}
        transaction={transaction}
      />
      <ListItemText primaryTypographyProps={{ align: "right" }} style={{ flexShrink: 0, paddingRight: 0 }}>
        {paymentSummary.length > 0 && <TransactionListBalanceChangeGrid balanceChanges={paymentSummary} />}
      </ListItemText>
    </ListItem>
  )
})

function OrderFillAmounts(props: { fill: OrderFill }) {
  const { bought, sold } = props.fill
  const balanceChanges = [
    { asset: sold.asset, balanceChange: sold.amount.mul(-1), publicKeys: [] },
    { asset: bought.asset, balanceChange: bought.amount, publicKeys: [] }
  ]

  return (
    <ListItemText primaryTypographyProps={{ align: "right" }} style={{ flexShrink: 0, paddingRight: 0 }}>
      <TransactionListBalanceChangeGrid balanceChanges={balanceChanges} />
    </ListItemText>
  )
}

/** Cannot be opened, as the transaction belongs to somebody else */
function OrderFillListItem(props: { className?: string; createdAt: string; fill: OrderFill }) {
  const isSmallScreen = useIsMobile()
  const { t } = useTranslation()

  return (
    <ListItem className={props.className}>
      <ListItemIcon style={{ marginRight: isSmallScreen ? 0 : undefined }}>
        <SwapHorizIcon />
      </ListItemIcon>
      <ListItemText
        primary={t("account.transactions.transaction-list.item.order-trade")}
        primaryTypographyProps={{ style: getTitleStyle(isSmallScreen) }}
        secondary={<Time time={props.createdAt} />}
        style={getTitleStyle(isSmallScreen)}
      />
      <OrderFillAmounts fill={props.fill} />
    </ListItem>
  )
}

function OrderFillGroupListItem(props: {
  className?: string
  expanded: boolean
  group: OrderFillGroup
  onToggle: (group: OrderFillGroup) => void
}) {
  const { expanded, group, onToggle } = props
  const isSmallScreen = useIsMobile()
  const { t } = useTranslation()
  const count = group.fills.length
  const ToggleIcon = expanded ? ExpandLessIcon : ExpandMoreIcon

  return (
    <ListItem aria-expanded={expanded} button className={props.className} onClick={() => onToggle(group)}>
      <ListItemIcon style={{ marginRight: isSmallScreen ? 0 : undefined }}>
        <SwapHorizIcon />
      </ListItemIcon>
      <ListItemText
        primary={
          <>
            {t("account.transactions.transaction-list.item.order-trade")}
            <ToggleIcon style={{ fontSize: "1.5em", marginLeft: 4, verticalAlign: "middle" }} />
          </>
        }
        primaryTypographyProps={{ style: getTitleStyle(isSmallScreen) }}
        secondary={
          <>
            {t("account.transactions.transaction-list.item.trade-count", {
              count,
              total: group.mayGrow ? `${count}+` : count
            })}
            &nbsp;&nbsp;|&nbsp; <Time time={group.created_at} />
          </>
        }
        style={getTitleStyle(isSmallScreen)}
      />
      <OrderFillAmounts fill={group.fill} />
    </ListItem>
  )
}

function GroupedOrderFillListItem(props: { className?: string; createdAt: string; fill: OrderFill }) {
  const isSmallScreen = useIsMobile()

  return (
    <ListItem className={props.className}>
      <ListItemText
        primary={new Date(props.createdAt).toLocaleString(undefined, { hour: "numeric", minute: "2-digit" })}
        primaryTypographyProps={{ style: { fontSize: isSmallScreen ? "0.8rem" : undefined } }}
        secondary={getFillPriceText(props.fill)}
        // Further than the title of the group
        style={{ paddingLeft: isSmallScreen ? 64 : 96 }}
      />
      <OrderFillAmounts fill={props.fill} />
    </ListItem>
  )
}

/** About 300 entries. Without a limit, a group that takes in all of them would load the whole history */
const MAX_AUTOMATIC_LOADS = 20

interface LoadMoreTransactionsListItemProps {
  /** Loads nothing by itself while something else covers the list, as that still counts as in view */
  isCovered: boolean
  oldestRowKey?: string
  onLoadMore: () => void
  pending?: boolean
  status?: string
}

const LoadMoreTransactionsListItem = React.memo(function LoadMoreTransactionsListItem(
  props: LoadMoreTransactionsListItemProps
) {
  const { isCovered, oldestRowKey, onLoadMore } = props
  const { t } = useTranslation()
  const ref = React.useRef<HTMLLIElement>(null)
  /** Since the row was out of view, or the button was pressed */
  const automaticLoads = React.useRef(0)

  React.useEffect(() => {
    if (isCovered) return

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => !entry.isIntersecting)) {
        automaticLoads.current = 0
      }
      if (entries[entries.length - 1].isIntersecting && automaticLoads.current < MAX_AUTOMATIC_LOADS) {
        automaticLoads.current++
        onLoadMore()
      }
    })
    observer.observe(ref.current!)
    return () => observer.disconnect()
    // A new observer also reports a row that stayed in view. So only older transactions are a reason to create one, or a
    // failed request would be repeated right away. The button is there to try again
  }, [isCovered, oldestRowKey, onLoadMore])

  const loadManually = () => {
    automaticLoads.current = 0
    onLoadMore()
  }

  return (
    <ListItem ref={ref} style={{ borderBottom: "none", minHeight: 75 }}>
      <ListItemText disableTypography style={{ textAlign: "center" }}>
        {props.status ? <Typography color="textSecondary">{props.status}</Typography> : null}
        <ActionButton
          onClick={loadManually}
          loading={props.pending}
          style={{ margin: "0 auto", paddingLeft: 16, paddingRight: 16 }}
          variant="text"
        >
          {t("account.transactions.transaction-list.load-more.label")}
        </ActionButton>
      </ListItemText>
    </ListItem>
  )
})

const useTransactionListStyles = makeStyles({
  // The theme does this only for rows that are buttons
  card: {
    background: "#FFFFFF",
    boxShadow: "0 8px 12px 0 rgba(0, 0, 0, 0.1)",

    "&:last-child": {
      borderBottomLeftRadius: 8,
      borderBottomRightRadius: 8
    }
  },
  listItem: {
    padding: "8px 24px",

    [breakpoints.down(600)]: {
      paddingLeft: 24,
      paddingRight: 24
    }
  }
})

const getDay = (time: string) => new Date(time).toDateString()
const getMidnight = () => new Date().setHours(0, 0, 0, 0)

/** When the current day started, so it only changes at midnight */
function useToday() {
  const [today, setToday] = React.useState(getMidnight)
  React.useEffect(() => {
    const timer = setInterval(() => setToday(getMidnight()), TIME_REFRESH_INTERVAL)
    return () => clearInterval(timer)
  }, [])
  return today
}

/** How far back the search for transactions with an address went */
function useSearchStatus(props: TransactionListProps) {
  const { t } = useTranslation()
  const oldest = props.allTransactions[props.allTransactions.length - 1]
  if (!oldest) return t("account.address-page.status.no-history")

  const date = new Date(oldest.created_at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric"
  })
  if (props.olderTransactionsAvailable) {
    return props.loadingMoreTransactions
      ? t("account.address-page.status.searching", { date })
      : t("account.address-page.status.paused", { date })
  }
  return props.transactions.length > 0
    ? t("account.address-page.status.end", { date })
    : t("account.address-page.status.no-match", { date })
}

interface TransactionListProps {
  account: Account
  /** Only for the page of that address */
  address?: string
  /** All that are loaded, also those that are left out of `transactions` */
  allTransactions: HistoryRow[]
  background?: React.CSSProperties["background"]
  loadingMoreTransactions?: boolean
  olderTransactionsAvailable?: boolean
  onFetchMoreTransactions: () => void
  title: React.ReactNode
  transactions: HistoryRow[]
}

function TransactionList(props: TransactionListProps) {
  const classes = useTransactionListStyles()
  const isSmallScreen = useIsMobile()
  const router = useRouter()
  const { i18n, t } = useTranslation()
  const today = useToday()

  const searchStatus = useSearchStatus(props)

  // The history stays behind the page of an address, and has the same transactions
  const isCovered = getOpenAddress(props.account.accountID, router.location.search) !== props.address
  const openedTxHash = !isCovered && matchesRoute(router.location.pathname, routes.showTransaction("*", "*"))
    ? (router.match.params as { id: string; subaction: string }).subaction
    : null

  const openedTransaction = React.useMemo(() => {
    if (!openedTxHash) {
      return null
    }

    const txResponse = props.allTransactions.find(
      (row): row is DecodedTransactionResponse => "hash" in row && row.hash === openedTxHash
    )

    // TODO: use decoded transaction from cache once we have it

    return txResponse || null
  }, [openedTxHash, props.allTransactions])

  /** Leads back to the page of the address, if this list is on it */
  const getSearch = React.useCallback(
    () => (props.address ? router.history.location.search : ""),
    [props.address, router.history]
  )

  const getAddressAction = React.useCallback(
    (address: string) =>
      openedTxHash && isValidAccountAddress(address) && hasAddressPage(props.account.accountID, address)
        ? () => router.history.push(routes.addressPage(props.account.id, address, `tx/${openedTxHash}`))
        : undefined,
    [openedTxHash, props.account.accountID, props.account.id, router.history]
  )

  const openTransaction = React.useCallback(
    (transactionHash: string) => {
      router.history.push(routes.showTransaction(props.account.id, transactionHash) + getSearch())
    },
    [getSearch, props.account.id, router.history]
  )

  const closeTransaction = React.useCallback(() => {
    router.history.push(routes.account(props.account.id) + getSearch())

    // A little hack to prevent :focus style being set again on list item after closing the dialog
    setTimeout(() => {
      if (document.activeElement) {
        ;(document.activeElement as HTMLElement).blur()
      }
    }, 0)
  }, [getSearch, props.account.id, router.history])

  // Keys of fills. A group is expanded if one of its fills is in here, so it does not matter what arrives around it
  const [expandedKeys, setExpandedKeys] = React.useState<string[]>([])

  const toggleGroup = React.useCallback((group: OrderFillGroup) => {
    const keys = group.fills.map((fill) => fill.key)
    setExpandedKeys((current) =>
      current.some((key) => keys.includes(key)) ? current.filter((key) => !keys.includes(key)) : [...current, keys[0]]
    )
  }, [])

  const rows = React.useMemo(
    () => groupOrderFills(props.transactions, Boolean(props.olderTransactionsAvailable)),
    [props.transactions, props.olderTransactionsAvailable]
  )

  const transactionListItems = React.useMemo(
    () => (
      <>
        {rows.map((row, index) => {
          const isFirstOfDay = index === 0 || getDay(rows[index - 1].created_at) !== getDay(row.created_at)
          const heading = isFirstOfDay ? (
            <ListSubheader className={classes.listItem} disableSticky>
              {getDayText(row.created_at, today, i18n.language, t)}
            </ListSubheader>
          ) : null

          if ("fills" in row) {
            const expanded = row.fills.some((fill) => expandedKeys.includes(fill.key))
            return (
              // Not animated, as the end of the animation would lose the focus
              <InlineErrorBoundary key={row.key} height={72}>
                {heading}
                <OrderFillGroupListItem
                  className={classes.listItem}
                  expanded={expanded}
                  group={row}
                  onToggle={toggleGroup}
                />
                {expanded
                  ? row.fills.map((fill) => (
                      <GroupedOrderFillListItem
                        key={fill.key}
                        className={`${classes.listItem} ${classes.card}`}
                        createdAt={fill.created_at}
                        fill={fill.fill}
                      />
                    ))
                  : null}
              </InlineErrorBoundary>
            )
          }
          return (
            <React.Fragment key={row.key}>
              {heading}
              <EntryAnimation
                // Animate only if it's a new tx, not if we just haven't rendered it before
                animate={Date.now() - new Date(row.created_at).getTime() < 10_000}
              >
                <InlineErrorBoundary height={72}>
                  {"fill" in row ? (
                    <OrderFillListItem
                      className={`${classes.listItem} ${classes.card}`}
                      createdAt={row.created_at}
                      fill={row.fill}
                    />
                  ) : (
                    <TransactionListItem
                      accountID={props.account.accountID}
                      className={classes.listItem}
                      createdAt={row.created_at}
                      exactPaymentSummary={row.exactPaymentSummary}
                      onOpenTransaction={openTransaction}
                      transaction={row.decodedTx}
                    />
                  )}
                </InlineErrorBoundary>
              </EntryAnimation>
            </React.Fragment>
          )
        })}
      </>
    ),
    [
      rows,
      expandedKeys,
      toggleGroup,
      props.account.accountID,
      classes.card,
      classes.listItem,
      openTransaction,
      i18n.language,
      t,
      today
    ]
  )

  const isEmpty = props.transactions.length === 0 && !props.olderTransactionsAvailable
  // The search for an address also has to look further if what is loaded has no match
  const searchedRows = props.address ? props.allTransactions : props.transactions

  return (
    <>
      {isEmpty && !props.address ? null : (
        <List disablePadding={isSmallScreen} style={{ background: props.background }}>
          <ListSubheader className={classes.listItem} disableSticky style={{ background: props.background }}>
            {props.title}
          </ListSubheader>
          {transactionListItems}
          {props.olderTransactionsAvailable ? (
            <LoadMoreTransactionsListItem
              isCovered={isCovered}
              oldestRowKey={searchedRows[searchedRows.length - 1]?.key}
              onLoadMore={props.onFetchMoreTransactions}
              pending={props.loadingMoreTransactions}
              status={props.address ? searchStatus : undefined}
            />
          ) : props.address ? (
            <ListItem style={{ borderBottom: "none", minHeight: 75 }}>
              <ListItemText
                primary={searchStatus}
                primaryTypographyProps={{ align: "center", color: "textSecondary", role: "status" } as any}
              />
            </ListItem>
          ) : null}
        </List>
      )}
      <AddressActionContext.Provider value={getAddressAction}>
        <TransactionReviewDialog
          open={openedTransaction !== null}
          account={props.account}
          disabled={true}
          paymentSummary={openedTransaction?.payments}
          showSource
          showSubmissionProgress={false}
          submittedAt={openedTransaction?.created_at}
          transaction={openedTransaction?.decodedTx || null}
          onClose={closeTransaction}
          onSubmitTransaction={doNothing}
        />
      </AddressActionContext.Provider>
    </>
  )
}

export default React.memo(TransactionList)
