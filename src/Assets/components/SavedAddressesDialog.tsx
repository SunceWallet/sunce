import { ListItem, ListItemText } from "@material-ui/core"
import Dialog from "@material-ui/core/Dialog"
import List from "@material-ui/core/List"
import AddIcon from "@material-ui/icons/Add"
import SettingsIcon from "@material-ui/icons/Settings"
import IconButton from "@material-ui/core/IconButton"
import React, { useState } from "react"
import { useTranslation } from "react-i18next"
import { FullscreenDialogTransition } from "~App/theme"
import ButtonListItem from "~Generic/components/ButtonListItem"
import MainTitle from "~Generic/components/MainTitle"
import { PublicKey } from "~Generic/components/PublicKey"
import ViewLoading from "~Generic/components/ViewLoading"
import { useIsMobile } from "~Generic/hooks/userinterface"
import { isValidAccountAddress } from "~Generic/lib/stellar-address"
import { DialogsContext } from "~App/contexts/dialogs"
import { SettingsContext } from "~App/contexts/settings"
import DialogBody from "~Layout/components/DialogBody"
import SavedAddressesDetailsDialog from "./SavedAddressesDetailsDialog"
import { SavedAddresses, SavedAddressesContext, useSavedAddressesSyncOnMount } from "~App/contexts/savedAddresses"
import { SearchField } from "~Generic/components/FormFields"
import SavedAddressesSyncStatus from "./SavedAddressesSyncStatus"

interface SavedAddressesListProps {
  addresses: SavedAddresses
  filterValue?: string
  onClick: (address: string) => void
  /** Offers the address in the search field, if it is complete and not saved */
  selectUnsaved?: boolean
}

export interface SavedAddressesDialogProps {
  address?: string
  readonly?: boolean
  onSelect?: (address: string) => void
  onClose: () => void
}

const SavedAddressesList = React.memo(function SavedAddressesList(props: SavedAddressesListProps) {
  const isSmallScreen = useIsMobile()

  const sortedList = React.useMemo(
    () =>
      Object.keys(props.addresses)
        .map(address => ({ address, label: props.addresses[address].label }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [props.addresses]
  )

  const filterSubstr = React.useMemo(() => (props.filterValue || "").toLocaleLowerCase(), [props.filterValue])

  const filteredList = React.useMemo(
    () =>
      sortedList.filter(
        ({ address, label }) =>
          address.toLowerCase().includes(filterSubstr) || label.toLocaleLowerCase().includes(filterSubstr)
      ),
    [sortedList, filterSubstr]
  )

  const { t } = useTranslation()
  const searched = (props.filterValue || "").trim()
  const unsavedAddress =
    props.selectUnsaved && isValidAccountAddress(searched) && !props.addresses[searched] ? searched : undefined

  return (
    <>
      {unsavedAddress && (
        <ListItem button onClick={() => props.onClick(unsavedAddress)}>
          <ListItemText
            primary={t("account.saved-addresses.item.open-address")}
            secondary={unsavedAddress}
            secondaryTypographyProps={{ style: { overflowWrap: "anywhere" } }}
          />
        </ListItem>
      )}
      {filteredList.map(({ address, label }) => {
        return (
          <ListItem
            key={`saved-${address}`}
            button={Boolean(props.onClick) as any}
            onClick={() => {
              return props.onClick(address)
            }}
          >
            <ListItemText
              primary={label}
              secondary={
                <PublicKey
                  publicKey={address}
                  testnet={false}
                  showRaw={true}
                  variant={isSmallScreen ? "short" : "full"}
                />
              }
            />
          </ListItem>
        )
      })}
      {filteredList.length === 0 && !unsavedAddress && (
        <ListItemText
          primary={t("account.saved-addresses.item.no-result.primary")}
          secondary={t("account.saved-addresses.item.no-result.secondary")}
        />
      )}
    </>
  )
})

function SavedAddressesDialog(props: SavedAddressesDialogProps) {
  const { t } = useTranslation()

  const { savedAddresses, add, remove, lastSyncAt, syncStatus } = React.useContext(SavedAddressesContext)
  const [editingAddress, setEditingAddress] = useState<{ label: string; address: string } | null>(
    props.address ? { address: props.address, label: savedAddresses[props.address]?.label || "" } : null
  )
  const { savedAddressesSyncEnabled } = React.useContext(SettingsContext)
  useSavedAddressesSyncOnMount()

  const openAddAddressDialog = () => {
    setEditingAddress({ address: "", label: "" })
  }

  const closeAddAddressDialog = () => {
    if (props.address) {
      props.onClose()
    }
    setEditingAddress(null)
  }

  const openAddressDetails = (address: string) => {
    const entry = savedAddresses[address]
    setEditingAddress({ address, label: entry?.label || "" })
  }

  const handleSaveAddress = (address: string, label: string) => {
    add(address, label)
    closeAddAddressDialog()
  }

  const handleRemoveAddress = (address: string) => {
    remove(address)
    closeAddAddressDialog()
  }

  const [searchFieldValue, setSearchFieldValue] = React.useState("")
  const onSearchFieldChange = React.useCallback((event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setSearchFieldValue(event.target.value)
  }, [])

  const handleAddressClick = (address: string) => {
    if (props.onSelect) return props.onSelect(address)
    if (!props.readonly) return openAddressDetails(address)
  }

  const { openSavedAddressesSettings } = React.useContext(DialogsContext)

  const navigateToSavedAddressesSettings = React.useCallback(() => {
    openSavedAddressesSettings({})
  }, [openSavedAddressesSettings])

  const navigateToSavedAddressesSyncSettings = React.useCallback(() => {
    openSavedAddressesSettings({ syncSettingsOpen: true })
  }, [openSavedAddressesSettings])

  return (
    <DialogBody
      excessWidth={12}
      top={
        <MainTitle
          onBack={props.onClose}
          title={t("account.saved-addresses.title")}
          actions={
            <div style={{ alignItems: "center", display: "flex" }}>
              {savedAddressesSyncEnabled && (
                <SavedAddressesSyncStatus
                  compact
                  lastSyncAt={lastSyncAt}
                  onClick={navigateToSavedAddressesSyncSettings}
                  status={syncStatus}
                />
              )}
              <IconButton onClick={navigateToSavedAddressesSettings} style={{ color: "black" }}>
                <SettingsIcon />
              </IconButton>
            </div>
          }
        />
      }
    >
      <SearchField
        autoFocus
        onChange={onSearchFieldChange}
        value={searchFieldValue}
        placeholder={t("account.saved-addresses.search-field.placeholder")}
      />
      <List style={{ margin: "0 -8px" }}>
        {!props.readonly && (
          <ButtonListItem gutterBottom onClick={openAddAddressDialog}>
            <AddIcon />
            &nbsp;&nbsp;{t("account.saved-addresses.button.add.label")}
          </ButtonListItem>
        )}
        <SavedAddressesList
          addresses={savedAddresses}
          onClick={handleAddressClick}
          filterValue={searchFieldValue}
          selectUnsaved={Boolean(props.onSelect)}
        />
      </List>
      <Dialog
        fullScreen
        open={!!editingAddress}
        onClose={closeAddAddressDialog}
        TransitionComponent={FullscreenDialogTransition}
      >
        <React.Suspense fallback={<ViewLoading />}>
          <SavedAddressesDetailsDialog
            address={editingAddress?.address}
            label={editingAddress?.label}
            onSave={handleSaveAddress}
            onRemove={editingAddress && savedAddresses[editingAddress.address] ? handleRemoveAddress : undefined}
            onClose={closeAddAddressDialog}
          />
        </React.Suspense>
      </Dialog>
    </DialogBody>
  )
}

export default React.memo(SavedAddressesDialog)
