import React from "react"
import { useTranslation } from "react-i18next"
import ButtonBase from "@material-ui/core/ButtonBase"
import Dialog from "@material-ui/core/Dialog"
import Typography from "@material-ui/core/Typography"
import AccountActions from "~Account/components/AccountActions"
import AccountCreationActions from "~AccountCreation/components/AccountCreationActions"
import NoPasswordConfirmation from "~AccountCreation/components/NoPasswordConfirmation"
import { AccountCreation } from "~AccountCreation/types/types"
import useAccountCreation from "~AccountCreation/hooks/useAccountCreation"
import AccountHeaderCard from "~Account/components/AccountHeaderCard"
import AddressDialog from "~Account/components/AddressDialog"
import HiddenSendersDialog from "~Account/components/HiddenSendersDialog"
import PullToRefresh from "~Account/components/PullToRefresh"
import TransactionListPlaceholder from "~Account/components/TransactionListPlaceholder"
import { getOpenAddress, hasAddressPage } from "~Account/lib/addressPage"
import SavedAddressesDialog from "~Assets/components/SavedAddressesDialog"
import DataStatus from "~Generic/components/DataStatus"
import InlineLoader from "~Generic/components/InlineLoader"
import { VerticalLayout } from "~Layout/components/Box"
import { Section } from "~Layout/components/Page"
import ScrollableBalances from "~Generic/components/ScrollableBalances"
import { PublicKey } from "~Generic/components/PublicKey"
import withFallback from "~Generic/hocs/withFallback"
import PaymentDialog from "~Payment/components/PaymentDialog"
import PendingSubmissionNotice from "~Transaction/components/PendingSubmissionNotice"
import ReceivePaymentDialog from "~Payment/components/ReceivePaymentDialog"
import ViewLoading from "~Generic/components/ViewLoading"
import { Account, AccountsContext } from "~App/contexts/accounts"
import { DialogsContext } from "~App/contexts/dialogs"
import { trackError } from "~App/contexts/notifications"
import * as routes from "~App/routes"
import { warningColor, FullscreenDialogTransition } from "~App/theme"
import { useLiveAccountData } from "~Generic/hooks/stellar-subscriptions"
import { useClipboard, useIsMobile, useRouter } from "~Generic/hooks/userinterface"
import { getLastArgumentFromURL } from "~Generic/lib/url"
import { matchesRoute, matchesRouteWithParams } from "~Generic/lib/routes"
import { InlineErrorBoundary, HideOnError } from "~Generic/components/ErrorBoundaries"
import { TransactionRequestContext } from "~App/contexts/transactionRequest"
import { WalletConnectContext } from "~App/contexts/walletConnect"
import { isStellarUri, parseStellarUri, StellarUriType } from "@suncewallet/stellar-uri"
import { isPublicKey, isStellarAddress } from "~Generic/lib/stellar-address"
import QRImportDialog from "~Generic/components/QRImport"
import { isWalletConnectURI } from "~WalletConnect/lib/stellar"
import { workers } from "~Workers/worker-controller"

const modules = {
  AssetDetailsDialog: import("../../Assets/components/AssetDetailsDialog"),
  BalanceDetailsDialog: import("../../Assets/components/BalanceDetailsDialog"),
  DataEntriesDialog: import("./DataEntriesDialog"),
  SignTransactionDialog: import("./SignTransactionDialog"),
  LumenPurchaseDialog: import("../../LumenPurchase/components/LumenPurchaseDialog"),
  TradeAssetDialog: import("../../Trading/components/TradingDialog"),
  TransferDialog: import("../../TransferService/components/ConnectedTransferDialog")
}

const AccountSettings = withFallback(
  React.lazy(() => import("../../AccountSettings/components/AccountSettings")),
  <TransactionListPlaceholder />
)
const AccountTransactions = withFallback(
  React.lazy(() => import("./AccountTransactions")),
  <TransactionListPlaceholder />
)
const AccountCreationOptions = withFallback(
  React.lazy(() => import("../../AccountCreation/components/AccountCreationOptions")),
  <ViewLoading />
)

const AssetDetailsDialog = withFallback(
  React.lazy(() => modules.AssetDetailsDialog),
  <ViewLoading />
)
const BalanceDetailsDialog = withFallback(
  React.lazy(() => modules.BalanceDetailsDialog),
  <ViewLoading />
)
const DataEntriesDialog = withFallback(
  React.lazy(() => modules.DataEntriesDialog),
  <ViewLoading />
)
const SignTransactionDialog = withFallback(
  React.lazy(() => modules.SignTransactionDialog),
  <ViewLoading />
)
const LumenPurchaseDialog = withFallback(
  React.lazy(() => modules.LumenPurchaseDialog),
  <ViewLoading />
)
const TradeAssetDialog = withFallback(
  React.lazy(() => modules.TradeAssetDialog),
  <ViewLoading />
)

// The TransferDialog has it's own lazy-loading stage, but a parcel bundler bug requires us
// to lazy-load that lazy-loading stage as well…
const TransferDialog = withFallback(
  React.lazy(() => modules.TransferDialog),
  <ViewLoading />
)

const NotCosignerOnLedgerWarning = React.memo(function NotCosignerOnLedgerWarning(props: { account: Account }) {
  const accountData = useLiveAccountData(props.account.accountID, props.account.testnet)
  const clipboard = useClipboard()
  const { t } = useTranslation()

  const handleClick = React.useCallback(() => {
    clipboard.copyToClipboard(props.account.publicKey)
  }, [clipboard, props.account.publicKey])

  if (!props.account || !accountData || accountData.signers.some((signer) => signer.key === props.account?.publicKey)) {
    // We are still waiting for the data or this key is in fact co-signer of the account
    return null
  }

  return (
    <VerticalLayout padding="16px" style={{ backgroundColor: warningColor, textAlign: "center" }}>
      <Typography gutterBottom>{t("account.cosigner.not-cosigner-yet.note")}</Typography>
      <Typography gutterBottom>{t("account.cosigner.not-cosigner-yet.label")}</Typography>
      <ButtonBase onClick={handleClick} style={{ alignSelf: "center", width: "fit-content" }}>
        <Typography align="center" style={{ textDecoration: "underline" }}>
          <PublicKey
            publicKey={props.account.publicKey}
            showRaw
            style={{ wordBreak: "break-word" }}
            testnet={props.account.testnet}
          />
        </Typography>
      </ButtonBase>
    </VerticalLayout>
  )
})

interface AccountPageContentProps {
  account: Account | undefined
  testnet: boolean
}

const AccountPageContent = React.memo(function AccountPageContent(props: AccountPageContentProps) {
  const isSmallScreen = useIsMobile()
  const router = useRouter()
  const { t } = useTranslation()
  const { renameAccount } = React.useContext(AccountsContext)
  const [accountToBackup, setAccountToBackup] = React.useState<Account | null>(null)
  const [accountCreationPending, setAccountCreationPending] = React.useState(false)
  const [noPasswordDialogOpen, setNoPasswordDialogOpen] = React.useState(false)
  const [isQRScannerOpen, setQRScannerOpen] = React.useState(false)
  const [scannedPaymentData, setScannedPaymentData] = React.useState<{ destination: string; query?: string } | null>(
    null
  )

  const { setURI } = React.useContext(TransactionRequestContext)
  const walletConnect = React.useContext(WalletConnectContext)

  const scrollerRef = React.useRef<HTMLElement>(null)
  const visibleAccountID = props.account?.accountID

  React.useEffect(() => {
    if (visibleAccountID) {
      // Without suspending, as saved data can be shown before the worker has started
      const setVisible = (accountID: string | null) =>
        workers.then(({ netWorker }) => netWorker.setVisibleAccount(props.testnet, accountID)).catch(trackError)

      setVisible(visibleAccountID)
      return () => void setVisible(null)
    }
  }, [props.testnet, visibleAccountID])

  const showAccountCreation =
    matchesRoute(router.location.pathname, routes.createAccount(props.testnet), false) ||
    matchesRoute(router.location.pathname, routes.importAccount(props.testnet), false) ||
    matchesRoute(router.location.pathname, routes.joinSharedAccount(props.testnet), false) ||
    matchesRoute(router.location.pathname, routes.newAccount(props.testnet), false)

  const showAccountCreationOptions = matchesRoute(router.location.pathname, routes.newAccount(props.testnet), false)

  const showAccountSettings = matchesRoute(router.location.pathname, routes.accountSettings("*"), false)
  const showAssetDetails =
    matchesRoute(router.location.pathname, routes.assetDetails("*", "*")) &&
    !matchesRoute(router.location.pathname, routes.manageAccountAssets("*"))
  const showAssetTrading = matchesRoute(router.location.pathname, routes.tradeAsset("*"))
  const showBalanceDetails = matchesRoute(router.location.pathname, routes.balanceDetails("*"))
  const showCreatePayment = matchesRouteWithParams(
    router.location.pathname,
    routes.createPayment(":accountId", ":assetId?")
  )
  const openAddress = props.account && getOpenAddress(props.account.accountID, router.location.search)
  // The page still shows it while it slides out
  const lastOpenAddress = React.useRef<string>()
  lastOpenAddress.current = openAddress || lastOpenAddress.current
  const showDeposit = matchesRoute(router.location.pathname, routes.depositAsset("*"))
  const showSavedAddresses = matchesRoute(router.location.pathname, routes.savedAddresses("*"))
  const showHiddenSenders = matchesRoute(router.location.pathname, routes.hiddenSenders("*"))
  const showDataEntries = matchesRoute(router.location.pathname, routes.dataEntries("*"))
  const showSignTransaction = matchesRoute(router.location.pathname, routes.signTransaction("*"))
  const showLumenPurchase = matchesRoute(router.location.pathname, routes.purchaseLumens("*"))
  const showReceivePayment = matchesRoute(router.location.pathname, routes.receivePayment("*"))
  const showWithdrawal = matchesRoute(router.location.pathname, routes.withdrawAsset("*"))

  const showSendReceiveButtons = !matchesRoute(router.location.pathname, routes.accountSettings("*"), false)

  const { accountCreation, accountCreationErrors, createAccount, setAccountCreation, validateAccountCreation } =
    useAccountCreation({
      cosigner: matchesRoute(router.location.pathname, routes.joinSharedAccount(props.testnet), false),
      import: matchesRoute(router.location.pathname, routes.importAccount(props.testnet), false),
      testnet: props.testnet
    })

  const headerHeight = showAccountCreation
    ? isSmallScreen
      ? 128
      : 120
    : isSmallScreen
      ? 150
      : showSendReceiveButtons
        ? 272
        : 184

  const navigateTo = React.useMemo(() => {
    const accountID = props.account?.id
    return {
      accountSettings: accountID ? () => router.history.push(routes.accountSettings(accountID)) : undefined,
      addAssets: accountID ? () => router.history.push(routes.manageAccountAssets(accountID)) : undefined,
      deposit: accountID ? () => router.history.push(routes.depositAsset(accountID)) : undefined,
      balanceDetails: accountID ? () => router.history.push(routes.balanceDetails(accountID)) : undefined,
      savedAddresses: accountID ? () => router.history.push(routes.savedAddresses(accountID)) : undefined,
      hiddenSenders: accountID ? () => router.history.push(routes.hiddenSenders(accountID)) : undefined,
      dataEntries: accountID ? () => router.history.push(routes.dataEntries(accountID)) : undefined,
      signTransaction: accountID ? () => router.history.push(routes.signTransaction(accountID)) : undefined,
      createPayment: accountID ? () => router.history.push(routes.createPayment(accountID)) : undefined,
      purchaseLumens: accountID ? () => router.history.push(routes.purchaseLumens(accountID)) : undefined,
      receivePayment: accountID ? () => router.history.push(routes.receivePayment(accountID)) : undefined,
      tradeAssets: accountID ? () => router.history.push(routes.tradeAsset(accountID)) : undefined,
      transactions: accountID ? () => router.history.push(routes.account(accountID)) : undefined,
      walletConnect: accountID
        ? () => router.history.push(`${routes.manageWalletConnect()}?account=${encodeURIComponent(accountID)}`)
        : undefined,
      withdraw: accountID ? () => router.history.push(routes.withdrawAsset(accountID)) : undefined
    }
  }, [router.history, props.account])

  const hasWalletConnectConnections = React.useMemo(() => {
    if (!props.account) return false

    return walletConnect.sessions.some(session => {
      const approvedAccounts = session?.namespaces?.stellar?.accounts
      if (!Array.isArray(approvedAccounts)) return false

      return approvedAccounts.some((accountID: string) => accountID.split(":")[2] === props.account?.publicKey)
    })
  }, [props.account, walletConnect.sessions])

  const closeAssetDetails = React.useCallback(() => {
    // We might need to go back to either "balance details" or "add assets"
    router.history.goBack()
  }, [router.history])

  const closeDialog = () => {
    setScannedPaymentData(null)
    if (props.account) {
      // Leads back to the page of an address, if there is one below the dialog
      router.history.push(routes.account(props.account.id) + (openAddress ? router.location.search : ""))
    }
  }

  const closeAddressPage = () => {
    if (props.account) {
      router.history.push(routes.closeAddressPage(props.account.id, router.location.search))
    }
  }

  const { openSavedAddresses } = React.useContext(DialogsContext)
  const selectSavedAddress = (address: string) => {
    if (props.account && hasAddressPage(props.account.accountID, address)) {
      router.history.push(routes.addressPage(props.account.id, address, "saved-addresses"))
    } else {
      // Without a page, this is the only way to change or remove it
      openSavedAddresses({ address })
    }
  }

  const performRenaming = React.useCallback(
    (newName: string) => {
      if (props.account) {
        renameAccount(props.account.id, newName).catch(trackError)
      } else {
        setAccountCreation((creation) => ({
          ...creation,
          name: newName
        }))
      }
    },
    [props.account, renameAccount, setAccountCreation]
  )

  const updateAccountCreation = React.useCallback(
    (update: Partial<AccountCreation>) => {
      setAccountCreation((prev) => ({
        ...prev,
        ...update
      }))
    },
    [setAccountCreation]
  )

  const createNewAccount = React.useCallback(() => {
    // The confirmation can still be clicked while it fades out
    if (accountCreationPending) return
    setAccountCreationPending(true)
    ; (async () => {
      const account = await createAccount(accountCreation)

      if (!accountCreation.import && !props.testnet) {
        setAccountToBackup(account)
      } else {
        router.history.push(routes.account(account.id))
      }
    })()
      .catch(trackError)
      .then(() => setAccountCreationPending(false))
  }, [accountCreation, accountCreationPending, createAccount, props.testnet, router.history])

  const onCreateAccount = React.useCallback(() => {
    if (!validateAccountCreation(accountCreation)) {
      return
    }

    if (!accountCreation.requiresPassword && !props.testnet) {
      setNoPasswordDialogOpen(true)
    } else {
      createNewAccount()
    }
  }, [accountCreation, createNewAccount, props.testnet, validateAccountCreation])

  const closeNoPasswordDialog = React.useCallback(() => {
    setNoPasswordDialogOpen(false)
  }, [])

  const confirmNoPasswordDialog = React.useCallback(() => {
    setNoPasswordDialogOpen(false)
    createNewAccount()
  }, [createNewAccount])

  const closeBackupDialog = React.useCallback(() => {
    if (accountToBackup) {
      router.history.push(routes.account(accountToBackup.id))
    }
  }, [accountToBackup, router.history])

  const handleBackNavigation = React.useCallback(() => {
    if (showAccountCreation && accountToBackup) {
      setAccountToBackup(null)
    } else {
      router.history.push(routes.routeUp(router.location.pathname))
    }
  }, [accountToBackup, router.history, router.location, showAccountCreation])

  // QR Scanner handlers
  const openQRScanner = React.useCallback(() => {
    setQRScannerOpen(true)
  }, [])

  const closeQRScanner = React.useCallback(() => {
    setQRScannerOpen(false)
  }, [])

  const processScannedPaymentData = React.useCallback((scannedData: { destination: string; query?: string }) => {
    const { destination, query } = scannedData
    const preselectedParams: any = { destination }

    if (query) {
      const searchParams = new URLSearchParams(query)
      const memoValue = searchParams.get("dt")

      if (memoValue) {
        preselectedParams.memo = memoValue
        preselectedParams.memoType = "id"
      }
    }

    return preselectedParams
  }, [])

  const handleQRScan = React.useCallback(
    (data: string | null) => {
      if (!data) return

      if (props.account && isWalletConnectURI(data)) {
        walletConnect.pair(data, props.account).catch(trackError)
        closeQRScanner()
        return
      }

      // Handle SEP-07 URIs (both Pay and Transaction)
      if (isStellarUri(data)) {
        const stellarUri = parseStellarUri(data)
        if (stellarUri.operation === StellarUriType.Pay || stellarUri.operation === StellarUriType.Transaction) {
          // Set the URI in the TransactionRequestContext to trigger the existing SEP-07 dialog
          setURI(stellarUri)
          closeQRScanner()
          return
        }
      }

      // Handle plain address or Kraken-style URI (<destination>?dt=<memoid>)
      const [destination, query] = data.split("?")

      if (isPublicKey(destination) || isStellarAddress(destination)) {
        // Set the scanned data in state to trigger the PaymentDialog
        setScannedPaymentData({ destination, query })
        closeQRScanner()
        return
      }

      // If we get here, it's an unrecognized format
      trackError(new Error(`Unrecognized QR code format: ${data}`))
      closeQRScanner()
    },
    [closeQRScanner, props.account, setURI, walletConnect]
  )

  const creationTitle = props.testnet
    ? t("create-account.header.placeholder.testnet")
    : t("create-account.header.placeholder.mainnet")

  // Let's memo the AccountHeaderCard as it's pretty expensive to re-render
  const headerCard = React.useMemo(
    () => (
      <AccountHeaderCard
        account={
          showAccountCreationOptions ? { ...accountCreation, name: creationTitle } : props.account || accountCreation
        }
        editableAccountName={
          showAccountSettings || (showAccountCreation && !showAccountCreationOptions && !accountToBackup)
        }
        error={accountCreationErrors.name}
        onAccountSettings={navigateTo.accountSettings}
        onAccountTransactions={navigateTo.transactions}
        onClose={handleBackNavigation}
        onDeposit={navigateTo.deposit}
        onManageAssets={navigateTo.balanceDetails}
        onSavedAddresses={navigateTo.savedAddresses}
        onHiddenSenders={navigateTo.hiddenSenders}
        onDataEntries={navigateTo.dataEntries}
        onSignTransaction={navigateTo.signTransaction}
        onReceiveFunds={navigateTo.receivePayment}
        onPurchaseLumens={navigateTo.purchaseLumens}
        onRename={performRenaming}
        onTrade={navigateTo.tradeAssets}
        onWalletConnect={navigateTo.walletConnect}
        onWithdraw={navigateTo.withdraw}
        onReadQRCode={openQRScanner}
        walletConnectActive={hasWalletConnectConnections}
      >
        <HideOnError>
          {props.account ? (
            <ScrollableBalances account={props.account} onClick={navigateTo.balanceDetails} style={{ marginTop: 8 }} />
          ) : null}
          {isSmallScreen || !props.account ? null : (
            <React.Suspense fallback={<InlineLoader />}>
              <AccountActions
                account={props.account}
                hidden={!showSendReceiveButtons}
                onCreatePayment={navigateTo.createPayment!}
                onReceivePayment={navigateTo.receivePayment!}
              />
            </React.Suspense>
          )}
        </HideOnError>
      </AccountHeaderCard>
    ),
    [
      accountCreation,
      accountCreationErrors.name,
      accountToBackup,
      creationTitle,
      handleBackNavigation,
      hasWalletConnectConnections,
      isSmallScreen,
      navigateTo,
      openQRScanner,
      performRenaming,
      props.account,
      showAccountCreation,
      showAccountCreationOptions,
      showAccountSettings,
      showSendReceiveButtons
    ]
  )

  return (
    <VerticalLayout height="100%">
      <Section top brandColored grow={0} minHeight={headerHeight} shrink={0}>
        <React.Suspense fallback={<ViewLoading />}>{headerCard}</React.Suspense>
      </Section>
      {props.account?.cosignerOf ? <NotCosignerOnLedgerWarning account={props.account} /> : null}
      {props.account ? (
        <DataStatus accountIDs={[props.account.accountID]} hideUpdating testnet={props.account.testnet} />
      ) : null}
      {props.account ? <PendingSubmissionNotice account={props.account} /> : null}
      {props.account ? (
        <PullToRefresh account={props.account} disabled={showAccountSettings} scrollerRef={scrollerRef} />
      ) : null}
      <Section
        bottom={!isSmallScreen}
        ref={scrollerRef}
        style={{
          backgroundColor: "#fcfcfc",
          flexGrow: 1,
          flexShrink: 1,
          height: "100%",
          padding: isSmallScreen ? 0 : "0 24px",
          overflowY: "auto",
          // Otherwise browsers may reload the page when it is pulled down
          overscrollBehaviorY: "contain"
        }}
      >
        <InlineErrorBoundary>
          {showAccountCreation ? (
            <React.Suspense fallback={<ViewLoading />}>
              <AccountCreationOptions
                accountCreation={accountCreation}
                accountToBackup={accountToBackup}
                errors={accountCreationErrors}
                onFinishBackup={closeBackupDialog}
                onUpdateAccountCreation={updateAccountCreation}
              />
            </React.Suspense>
          ) : showAccountSettings ? (
            <React.Suspense fallback={<TransactionListPlaceholder />}>
              <AccountSettings account={props.account!} />
            </React.Suspense>
          ) : (
            <React.Suspense fallback={<TransactionListPlaceholder />}>
              <AccountTransactions account={props.account!} />
            </React.Suspense>
          )}
        </InlineErrorBoundary>
      </Section>
      {isSmallScreen && props.account ? (
        <React.Suspense fallback={<ViewLoading />}>
          <AccountActions
            account={props.account}
            bottomOfScreen
            hidden={!showSendReceiveButtons}
            onCreatePayment={navigateTo.createPayment!}
            onReceivePayment={navigateTo.receivePayment!}
          />
        </React.Suspense>
      ) : !props.account && !accountToBackup ? (
        <AccountCreationActions
          bottomOfScreen={isSmallScreen}
          loading={accountCreationPending}
          onActionButtonClick={onCreateAccount}
          testnet={props.testnet}
        />
      ) : null}

      {props.account ? (
        <>
          <Dialog
            open={showBalanceDetails || showAssetDetails}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <BalanceDetailsDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showAssetDetails}
            fullScreen
            onClose={navigateTo.balanceDetails}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <AssetDetailsDialog
                account={props.account}
                assetID={showAssetDetails ? getLastArgumentFromURL(router.location.pathname) : "XLM"}
                onClose={closeAssetDetails}
              />
            </React.Suspense>
          </Dialog>
          {/* Before the dialogs that can be opened from it, as the last one is on top after a reload */}
          <Dialog
            open={Boolean(openAddress)}
            fullScreen
            onClose={closeAddressPage}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              {lastOpenAddress.current ? (
                <AddressDialog
                  key={lastOpenAddress.current}
                  account={props.account}
                  address={lastOpenAddress.current}
                  onClose={closeAddressPage}
                />
              ) : null}
            </React.Suspense>
          </Dialog>
          <Dialog
            open={!!showCreatePayment || !!scannedPaymentData}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <PaymentDialog
                account={props.account}
                assetId={showCreatePayment?.assetId}
                onClose={closeDialog}
                preselectedParams={
                  scannedPaymentData
                    ? processScannedPaymentData(scannedPaymentData)
                    : openAddress
                      ? { destination: openAddress }
                      : undefined
                }
              />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showReceivePayment}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <ReceivePaymentDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showAssetTrading}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <TradeAssetDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showSavedAddresses}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <SavedAddressesDialog onClose={closeDialog} onSelect={selectSavedAddress} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showHiddenSenders}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <HiddenSendersDialog onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showDataEntries}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <DataEntriesDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showSignTransaction}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <SignTransactionDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showDeposit || showWithdrawal}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <TransferDialog
                account={props.account}
                onClose={closeDialog}
                type={showDeposit ? "deposit" : "withdrawal"}
              />
            </React.Suspense>
          </Dialog>
          <Dialog
            open={showLumenPurchase}
            fullScreen
            onClose={closeDialog}
            TransitionComponent={FullscreenDialogTransition}
          >
            <React.Suspense fallback={<ViewLoading />}>
              <LumenPurchaseDialog account={props.account} onClose={closeDialog} />
            </React.Suspense>
          </Dialog>
          {/* QR Scanner Dialog */}
          <QRImportDialog open={isQRScannerOpen} onClose={closeQRScanner} onError={trackError} onScan={handleQRScan} />
        </>
      ) : null}
      {props.account ? null : (
        <NoPasswordConfirmation
          onClose={closeNoPasswordDialog}
          onConfirm={confirmNoPasswordDialog}
          open={noPasswordDialogOpen}
        />
      )}
    </VerticalLayout>
  )
})

type AccountPageProps =
  | {
    accountCreation?: undefined
    accountID: string
  }
  | {
    accountCreation: "pubnet" | "testnet"
    accountID?: undefined
  }

function AccountPage(props: AccountPageProps) {
  const { accounts } = React.useContext(AccountsContext)
  const account = props.accountID ? accounts.find((someAccount) => someAccount.id === props.accountID) : undefined

  if (props.accountID && !account) {
    // FIXME: Use error boundaries
    return <div>Wallet account not found. ID: {props.accountID}</div>
  }

  return (
    <AccountPageContent account={account} testnet={account ? account.testnet : props.accountCreation === "testnet"} />
  )
}

export default React.memo(AccountPage)
