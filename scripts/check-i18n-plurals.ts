import assert from "node:assert"
import i18n from "i18next"
import de from "../i18n/de"
import en from "../i18n/en"
import es from "../i18n/es"
import ru from "../i18n/ru"
import srCyrl from "../i18n/sr-Cyrl"
import srLatn from "../i18n/sr-Latn"

// A missing plural form silently falls back to the "any single signature" text, which is wrong for multisig accounts.
const key = "account-settings.manage-signers.preset-description.m-out-of-n"

const locales = { de, en, es, ru, "sr-Cyrl": srCyrl, "sr-Latn": srLatn }

for (const [lng, translation] of Object.entries(locales)) {
  i18n.init({ lng, resources: { [lng]: { translation } }, initAsync: false })
  const t = i18n.getFixedT(lng)
  assert(!/\d/.test(t(key, { count: 1 })), `${lng}: singular text expected for 1 signature`)
  for (const count of [2, 5, 20]) {
    assert(t(key, { count }).includes(String(count)), `${lng}: plural text expected for ${count} signatures`)
  }
}
