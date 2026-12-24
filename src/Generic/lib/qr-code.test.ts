// @ts-expect-error: Comes with qrcode.react and has no types
import QRCode from "qr.js/lib/QRCode"
import { expect, test } from "vitest"
import { decodeQRCode } from "./qr-code"

const link =
  "web+stellar:pay?destination=GB6Z2R6BPTE5T54IWPXOQ26YW2PIGECZU6D4LPT5B5MNR2DRL55QYMCG&amount=67.53&memo=BP1369p36"
// The code from https://github.com/SunceWallet/sunce/issues/269
const blue = [88, 136, 184]

function draw(color: number[], moduleSize: number, background = [255, 255, 255]) {
  const code = new QRCode(-1, 2)
  code.addData(link)
  code.make()
  const margin = 4
  const size = (code.modules.length + 2 * margin) * moduleSize
  const data = new Uint8ClampedArray(size * size * 4).fill(255)

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const isDark = code.modules[Math.floor(y / moduleSize) - margin]?.[Math.floor(x / moduleSize) - margin]
      data.set(isDark ? color : background, (y * size + x) * 4)
    }
  }
  return { data, height: size, width: size } as ImageData
}

test.each([4, 8, 12, 16])("decodes black and blue codes with modules of %i px", size => {
  expect(decodeQRCode(draw([0, 0, 0], size))).toBe(link)
  expect(decodeQRCode(draw(blue, size))).toBe(link)
})

test("returns null for an image without a code", () => {
  expect(decodeQRCode(draw([255, 255, 255], 4))).toBe(null)
  expect(decodeQRCode(draw(blue, 4, blue))).toBe(null)
})
