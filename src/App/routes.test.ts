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

test.each(["GABC", "alice+b&c=d*example.org"])("the page of %s keeps its address", address => {
  const url = new URL(routes.addressPage("1", address, "saved-addresses"), "http://localhost")
  expect(url.pathname).toBe("/account/1")
  expect(url.searchParams.get("with")).toBe(address)
  expect(routes.closeAddressPage("1", url.search)).toBe("/account/1/saved-addresses")
})

test.each([
  ["?with=G&from=tx/abc123", "/account/1/tx/abc123"],
  ["?with=G&from=tx%2Fabc123", "/account/1/tx/abc123"],
  ["?with=G&from=saved-addresses", "/account/1/saved-addresses"],
  ["?with=G", "/account/1"],
  ["?with=G&from=settings", "/account/1"],
  ["?with=G&from=tx/../../2", "/account/1"],
  ["?with=G&from=/account/2", "/account/1"]
])("closing the page at %s leads to %s", (search, expected) => {
  expect(routes.closeAddressPage("1", search)).toBe(expected)
})
