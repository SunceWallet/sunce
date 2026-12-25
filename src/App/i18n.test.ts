import i18n from "i18next"
import { expect, test } from "vitest"
import de from "../../i18n/de"
import en from "../../i18n/en"
import es from "../../i18n/es"
import it from "../../i18n/it"
import ru from "../../i18n/ru"
import srCyrl from "../../i18n/sr-Cyrl"
import srLatn from "../../i18n/sr-Latn"

// A missing plural form silently falls back to the "any single signature" text, which is wrong for multisig accounts.
const key = "account-settings.manage-signers.preset-description.m-out-of-n"

const locales = { de, en, es, it, ru, "sr-Cyrl": srCyrl, "sr-Latn": srLatn }

test.each(Object.entries(locales))("%s has every plural form of the multisig description", (lng, translation) => {
  i18n.init({ lng, resources: { [lng]: { translation } }, initAsync: false })
  const t = i18n.getFixedT(lng)
  expect(t(key, { count: 1 })).not.toMatch(/\d/)
  for (const count of [2, 5, 20]) {
    expect(t(key, { count })).toContain(String(count))
  }
})

test.each(Object.entries(locales))("%s has every plural form of the number of trades", (lng, translation) => {
  i18n.init({ lng, resources: { [lng]: { translation } }, initAsync: false })
  const t = i18n.getFixedT(lng)
  for (const count of [2, 5, 21]) {
    const text = t("account.transactions.transaction-list.item.trade-count", { count, total: `${count}+` })
    expect(text).toMatch(new RegExp(`^${count}\\+ \\S+$`))
  }
})
