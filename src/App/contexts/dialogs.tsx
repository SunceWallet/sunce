import { Dialog } from "@material-ui/core"
import React from "react"
import { FullscreenDialogTransition } from "~App/theme"
import ViewLoading from "~Generic/components/ViewLoading"
import SavedAddressesDialog, { SavedAddressesDialogProps } from "../../Assets/components/SavedAddressesDialog"
import SavedAddressesSettings, { SavedAddressesSettingsProps } from "../../Assets/components/SavedAddressesSettings"

interface Props {
  children: React.ReactNode
}

type SavedAddressesSettingsDialogProps = Partial<SavedAddressesSettingsProps>

interface ContextType {
  openSavedAddresses: (params: Partial<SavedAddressesDialogProps> | null) => void
  openSavedAddressesSettings: (params: SavedAddressesSettingsDialogProps | null) => void
}

const initialValues: ContextType = {
  openSavedAddresses: () => undefined,
  openSavedAddressesSettings: () => undefined
}

const DialogsContext = React.createContext<ContextType>(initialValues)

export function DialogsProvider(props: Props) {
  const [savedAddressesDialog, setSavedAddressesDialog] = React.useState<Partial<SavedAddressesDialogProps> | null>(
    null
  )
  const [savedAddressesSettingsDialog, setSavedAddressesSettingsDialog] = React.useState<SavedAddressesSettingsDialogProps | null>(
    null
  )

  const closeSavedAddressesDialog = React.useCallback(() => {
    savedAddressesDialog?.onClose?.()
    setSavedAddressesDialog(null)
  }, [savedAddressesDialog])

  const closeSavedAddressesSettingsDialog = React.useCallback(() => {
    savedAddressesSettingsDialog?.onClose?.()
    setSavedAddressesSettingsDialog(null)
  }, [savedAddressesSettingsDialog])

  const context = {
    openSavedAddresses: setSavedAddressesDialog,
    openSavedAddressesSettings: setSavedAddressesSettingsDialog
  }

  return (
    <DialogsContext.Provider value={context}>
      {props.children}
      <React.Suspense fallback={null}>
        <Dialog
          open={!!savedAddressesDialog}
          fullScreen
          onClose={closeSavedAddressesDialog}
          TransitionComponent={FullscreenDialogTransition}
        >
          <React.Suspense fallback={<ViewLoading />}>
            <SavedAddressesDialog {...(savedAddressesDialog || {})} onClose={closeSavedAddressesDialog} />
          </React.Suspense>
        </Dialog>
        <Dialog
          open={!!savedAddressesSettingsDialog}
          fullScreen
          onClose={closeSavedAddressesSettingsDialog}
          TransitionComponent={FullscreenDialogTransition}
        >
          <React.Suspense fallback={<ViewLoading />}>
            <SavedAddressesSettings {...(savedAddressesSettingsDialog || {})} onClose={closeSavedAddressesSettingsDialog} />
          </React.Suspense>
        </Dialog>
      </React.Suspense>
    </DialogsContext.Provider>
  )
}

export { ContextType as DialogsContextType, DialogsContext }
