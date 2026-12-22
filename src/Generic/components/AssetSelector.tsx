import React from "react"
import { Asset } from "@stellar/stellar-sdk"
import ListItemIcon from "@material-ui/core/ListItemIcon"
import ListItemText from "@material-ui/core/ListItemText"
import MenuItem from "@material-ui/core/MenuItem"
import TextField, { TextFieldProps } from "@material-ui/core/TextField"
import { makeStyles } from "@material-ui/core/styles"
import { SingleBalance } from "~Account/components/AccountBalances"
import AssetLogo from "~Assets/components/AssetLogo"
import { AccountData } from "~Generic/lib/account"
import { balancelineToAsset, getAccountMinimumBalance, getSpendableBalance, stringifyAsset } from "../lib/stellar"
import { sortBalances } from "~Generic/lib/balances"
import { useAssetSettings } from "~Generic/hooks/useAssetSettings"
import { ListSubheader } from "@material-ui/core"
import { useTranslation } from "react-i18next"
import { SearchField } from "./FormFields"

const useAssetItemStyles = makeStyles(theme => ({
  icon: {
    [theme.breakpoints.up(600)]: {
      minWidth: 48
    }
  },
  logo: {
    width: 32,
    height: 32,

    [theme.breakpoints.up(600)]: {
      width: 28,
      height: 28
    }
  }
}))

interface AssetItemProps {
  asset: Asset
  balance: string
  disabled?: boolean
  isOwnAsset: boolean
  testnet: boolean
  // key + value props are expected here from React/Material-ui validation mechanisms
  key: string
  value: string
  style?: React.CSSProperties
}

const AssetItem = React.memo(
  React.forwardRef(function AssetItem(props: AssetItemProps, ref: React.Ref<HTMLLIElement>) {
    const classes = useAssetItemStyles()
    const { balance, isOwnAsset, testnet, ...reducedProps } = props

    return (
      <MenuItem {...reducedProps} key={props.key} ref={ref} value={props.value}>
        <ListItemIcon className={classes.icon}>
          <AssetLogo asset={props.asset} className={classes.logo} testnet={props.testnet} />
        </ListItemIcon>
        <ListItemText primaryTypographyProps={{ display: "block", noWrap: true }}>{props.asset.getCode()}</ListItemText>
        <SingleBalance assetCode="" balance={balance} showInfinity={isOwnAsset} style={{ flexShrink: 0, marginLeft: 16 }} />
      </MenuItem>
    )
  })
)

const useAssetSelectorStyles = makeStyles({
  helperText: {
    maxWidth: 100,
    whiteSpace: "nowrap"
  },
  input: {
    minWidth: 72
  },
  select: {
    fontSize: 18,
    fontWeight: 400
  },
  unselected: {
    opacity: 0.5
  },
  searchField: {
    backgroundColor: "white !important",
  }
})

interface AssetSelectorProps {
  accountData: AccountData
  autoFocus?: TextFieldProps["autoFocus"]
  children?: React.ReactNode
  className?: string
  disabled?: boolean
  disabledAssets?: Asset[]
  disableUnderline?: boolean
  helperText?: TextFieldProps["helperText"]
  inputError?: string
  label?: TextFieldProps["label"]
  margin?: TextFieldProps["margin"]
  minWidth?: number | string
  name?: string
  onChange?: (asset: Asset) => void
  showXLM?: boolean
  style?: React.CSSProperties
  testnet: boolean
  value?: Asset
}

function AssetSelector(props: AssetSelectorProps) {
  const { accountData, onChange } = props
  const classes = useAssetSelectorStyles()
  const { assetSettings } = useAssetSettings(accountData.account_id)

  const assets = React.useMemo(
    () => sortBalances(accountData.balances, assetSettings).map(balancelineToAsset),
    [accountData.balances, assetSettings]
  )

  const spendableBalances = React.useMemo(() => {
    const minimumBalance = getAccountMinimumBalance(accountData)
    return new Map(
      accountData.balances.map(line => {
        const spendable = getSpendableBalance(minimumBalance, line)
        return [stringifyAsset(line), spendable.gt(0) ? spendable.toFixed(7) : "0"]
      })
    )
  }, [accountData])

  const getBalanceProps = (asset: Asset) => ({
    balance: spendableBalances.get(stringifyAsset(asset)) || "0",
    isOwnAsset: asset.getIssuer() === accountData.account_id
  })

  const { t } = useTranslation()

  const [showHiddenClicked, setShowHiddenClicked] = React.useState(false)

  const visibleAssets = React.useMemo(() => {
    return assets.filter(asset => assetSettings[stringifyAsset(asset)]?.visibility !== "hidden")
  }, [assets, assetSettings])

  const hiddenAssets = React.useMemo(() => {
    return assets.filter(asset => assetSettings[stringifyAsset(asset)]?.visibility === "hidden")
  }, [assets, assetSettings])

  const hiddenAssetSelected = React.useMemo(() =>
    !!props.value && !!hiddenAssets.find(a => a.getCode() === props.value?.getCode())
    , [hiddenAssets, props.value])

  const showHidden = showHiddenClicked || hiddenAssetSelected

  const [open, setOpen] = React.useState(false)
  const handleOpen = React.useCallback(() => {
    setOpen(true)
    setSearchFieldValue("")
  }, [])
  const handleClose = React.useCallback(() => setOpen(false), [])

  const handleChange = React.useCallback(
    (event: React.ChangeEvent<{ name?: any; value: any }>, child: React.ComponentElement<AssetItemProps, any>) => {
      if (child.props.value === "showHidden") {
        setShowHiddenClicked(true)
        requestAnimationFrame(() => setOpen(true))
        return
      }
      // the search field's menu item has no asset
      if (child.props.asset && onChange) {
        setSearchFieldValue("")
        onChange(child.props.asset)
      }
    },
    [onChange]
  )

  const [searchFieldValue, setSearchFieldValue] = React.useState("")
  const onSearchFieldChange = React.useCallback((event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setSearchFieldValue(event.currentTarget.value || "")
  }, [])

  const matchesSearch = React.useCallback((asset: Asset) =>
    asset.getCode().toLowerCase().indexOf(searchFieldValue.toLowerCase()) >= 0
    , [searchFieldValue])

  const visibleAndFilteredAssets = React.useMemo(() => {
    return visibleAssets.filter(asset => !asset.isNative() && matchesSearch(asset))
  }, [visibleAssets, searchFieldValue])

  return (
    <TextField
      autoFocus={props.autoFocus}
      className={props.className}
      disabled={props.disabled}
      error={Boolean(props.inputError)}
      helperText={props.helperText}
      label={props.inputError ? props.inputError : props.label}
      margin={props.margin}
      onChange={handleChange as any}
      name={props.name}
      placeholder="Select an asset"
      select
      style={{ flexShrink: 0, ...props.style }}
      value={props.value && !open ? props.value.getCode() : ""}
      FormHelperTextProps={{
        className: classes.helperText
      }}
      InputProps={{
        classes: {
          root: classes.input
        },
        style: {
          minWidth: props.minWidth
        }
      }}
      SelectProps={{
        classes: {
          root: props.value ? undefined : classes.unselected,
          select: classes.select
        },
        open,
        onOpen: handleOpen,
        onClose: handleClose,
        displayEmpty: !props.value,
        disableUnderline: props.disableUnderline,
        renderValue: () => (props.value ? props.value.getCode() : t("generic.assets.select-an-asset-short"))
      }}
    >
      {!props.disabled && assets.length > 10 &&
        <MenuItem
          disableRipple
          className={classes.searchField}
        >
          <SearchField
            autoFocus
            fullWidth
            variant="standard"
            onChange={onSearchFieldChange}
            placeholder={t("generic.assets.select-an-asset")}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
            }}
            onKeyUp={(e) => {
              e.stopPropagation();
            }}
            className={classes.searchField}
          />
        </MenuItem>
      }
      {visibleAndFilteredAssets
        .map(asset => (
          <AssetItem
            {...getBalanceProps(asset)}
            asset={asset}
            disabled={props.disabledAssets && props.disabledAssets.some(someAsset => someAsset.equals(asset))}
            key={stringifyAsset(asset)}
            testnet={props.testnet}
            value={asset.getCode()}
          />
        ))}
      {props.showXLM && matchesSearch(Asset.native()) ? (
        <AssetItem
          {...getBalanceProps(Asset.native())}
          asset={Asset.native()}
          disabled={props.disabledAssets && props.disabledAssets.some(someAsset => someAsset.isNative())}
          key={stringifyAsset(Asset.native())}
          testnet={props.testnet}
          value={Asset.native().getCode()}
        />
      ) : null}
      {hiddenAssets && !showHidden && (
        <MenuItem value="showHidden">{t("generic.assets.show-hidden")}</MenuItem>
      )}
      {hiddenAssets && showHidden && <ListSubheader>{t("generic.assets.hidden-assets")}</ListSubheader>}
      {hiddenAssets && (
        hiddenAssets
          .filter(matchesSearch)
          .map(asset => (
            <AssetItem
              {...getBalanceProps(asset)}
              asset={asset}
              disabled={props.disabledAssets && props.disabledAssets.some(someAsset => someAsset.equals(asset))}
              key={stringifyAsset(asset)}
              testnet={props.testnet}
              value={asset.getCode()}
              style={{ display: showHidden ? "" : "none" }}
            />
          ))
      )}
    </TextField>
  )
}

export default React.memo(AssetSelector)
