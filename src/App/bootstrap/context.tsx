import React from "react"
import { AccountsProvider } from "../contexts/accounts"
import { AppModeProvider } from "../contexts/appMode"
import { CachingProviders } from "../contexts/caches"
import { NotificationsProvider } from "../contexts/notifications"
import { PendingSubmissionsProvider } from "../contexts/pendingSubmissions"
import { SettingsProvider } from "../contexts/settings"
import { SignatureDelegationProvider } from "../contexts/signatureDelegation"
import { StellarProvider } from "../contexts/stellar"
import { TransactionRequestProvider } from "../contexts/transactionRequest"
import { WalletConnectProvider } from "../contexts/walletConnect"
import { DialogsProvider } from "~App/contexts/dialogs"
import { SavedAddressesProvider } from "~App/contexts/savedAddresses"
import { HiddenSendersProvider } from "~App/contexts/hiddenSenders"

export function ContextProviders(props: { children: React.ReactNode }) {
  return (
    <SettingsProvider>
      <StellarProvider>
        <AccountsProvider>
          <WalletConnectProvider>
            <AppModeProvider>
              <SavedAddressesProvider>
                <HiddenSendersProvider>
                  <TransactionRequestProvider>
                    <CachingProviders>
                      <NotificationsProvider>
                        <DialogsProvider>
                          <SignatureDelegationProvider>
                            <PendingSubmissionsProvider>{props.children}</PendingSubmissionsProvider>
                          </SignatureDelegationProvider>
                        </DialogsProvider>
                      </NotificationsProvider>
                    </CachingProviders>
                  </TransactionRequestProvider>
                </HiddenSendersProvider>
              </SavedAddressesProvider>
            </AppModeProvider>
          </WalletConnectProvider>
        </AccountsProvider>
      </StellarProvider>
    </SettingsProvider>
  )
}
