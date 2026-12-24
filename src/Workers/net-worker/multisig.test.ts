import { expect, test } from "vitest"
import { MultisigTransactionResponse } from "~Generic/lib/multisig-service"
import { submitMultisigTransactionToStellarNetwork, submitSignature } from "./multisig"

test("a signature request without a callback URL is reported as such", async () => {
  const request = { hash: "abc", req: "web+stellar:tx?xdr=AAAA" } as MultisigTransactionResponse

  await expect(submitSignature(request, "AAAA")).rejects.toMatchObject({ name: "NoCallbackUrlError" })
  await expect(submitMultisigTransactionToStellarNetwork(request)).rejects.toMatchObject({ name: "NoCallbackUrlError" })
})
