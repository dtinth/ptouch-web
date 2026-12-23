/**
 * A label in black and white, laid out the way you read it: `x` runs along the tape and `y` runs
 * across it.
 */
export interface Bitmap {
  /** Dots along the tape. */
  readonly width: number
  /** Dots across the tape. */
  readonly height: number
  /** One byte per dot, row by row from the top left. Any value but `0` prints. */
  readonly data: Uint8Array
}

/** The part of the browser's `ImageData` that this library reads. Any RGBA image fits. */
export interface ImageDataLike {
  readonly width: number
  readonly height: number
  readonly data: ArrayLike<number>
}

export interface BitmapFromImageOptions {
  /** Pixels darker than this print. From 0 (nothing) to 255 (nearly everything). Default: 128. */
  threshold?: number
}

/** Turns an RGBA image into a bitmap. Transparent pixels count as white. */
export function bitmapFromImageData(
  image: ImageDataLike,
  { threshold = 128 }: BitmapFromImageOptions = {},
): Bitmap {
  const { width, height, data } = image
  const dots = new Uint8Array(width * height)
  for (let i = 0; i < dots.length; i++) {
    const p = i * 4
    const luma = 0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!
    const alpha = data[p + 3]! / 255
    dots[i] = luma * alpha + 255 * (1 - alpha) < threshold ? 1 : 0
  }
  return { width, height, data: dots }
}

export interface PadOptions {
  /** Blank dots to add before the label. */
  start?: number
  /** Blank dots to add after the label. */
  end?: number
}

/** Adds blank tape before or after a label. */
export function padBitmap(bitmap: Bitmap, { start = 0, end = 0 }: PadOptions): Bitmap {
  const width = start + bitmap.width + end
  const data = new Uint8Array(width * bitmap.height)
  for (let y = 0; y < bitmap.height; y++) {
    const row = bitmap.data.subarray(y * bitmap.width, (y + 1) * bitmap.width)
    data.set(row, y * width + start)
  }
  return { width, height: bitmap.height, data }
}
