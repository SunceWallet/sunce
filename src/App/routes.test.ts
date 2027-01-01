import { expect, test } from "vitest"
import * as routes from "./routes"

test.each([
  ["/", "", "/"],
  ["/account/1", "", "/"],
  ["/account/new/mainnet", "", "/"],
  ["/account/create/mainnet", "", "/account/new/mainnet"],
  ["/account/import/testnet", "", "/account/new/testnet"],
  ["/account/1/tx/abc", "", "/account/1"],
  ["/account/1/saved-addresses", "", "/account/1"],
  ["/account/1/settings", "", "/account/1"],
  ["/account/1/settings/export", "", "/account/1/settings"],
  ["/account/1/settings/signers", "", "/account/1/settings"],
  ["/account/1/settings/signers/details", "", "/account/1/settings/signers"],
  ["/settings", "", "/"],
  ["/settings/api-server", "", "/settings"],
  ["/settings/wallet-connect", "", "/settings"],
  ["/settings/wallet-connect", "?account=1", "/account/1"]
])("from %s%s, up leads to %s", (path, search, expected) => {
  expect(routes.routeUp(path, search)).toBe(expected)
})
