import jsQR from "jsqr"

/**
 * jsQR compares every pixel with its surroundings. The inside of a large square has no contrast, and is taken for white
 * unless it is close to black, so it misses many colored codes. Those are readable in pure black and white.
 */
function toBlackAndWhite({ data }: ImageData) {
  const brightness = (index: number) => 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2]
  const result = new Uint8ClampedArray(data.length).fill(255)

  let sum = 0
  for (let index = 0; index < data.length; index += 4) {
    sum += brightness(index)
  }
  const average = sum / (data.length / 4)

  for (let index = 0; index < data.length; index += 4) {
    if (brightness(index) < average) {
      result.fill(0, index, index + 3)
    }
  }
  return result
}

/** The content of the QR code in an opaque image, or `null` if there is none */
export function decodeQRCode(image: ImageData): string | null {
  const { data, height, width } = image
  // As it is first, since shadows on a photo can be darker than the average
  const code = jsQR(data, width, height) || jsQR(toBlackAndWhite(image), width, height)
  return code && code.data
}
