import { type Bitmap, bitmapFromImageData } from '../../src/index.ts'

/** Every label in the test bench is for 24 mm tape. */
export const HEIGHT = 128

export const SANS = 'system-ui, sans-serif'
/** Thai with loops, which are the finest details. */
export const THAI =
  '"Noto Sans Thai Looped", Thonburi, "Leelawadee UI", "Noto Sans Thai", sans-serif'

/** Draws a label in black on white, without grey edges. */
export function paint(width: number, draw: (context: CanvasRenderingContext2D) => void): Bitmap {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = HEIGHT
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = 'white'
  context.fillRect(0, 0, width, HEIGHT)
  context.fillStyle = 'black'
  context.strokeStyle = 'black'
  context.textBaseline = 'middle'
  draw(context)
  return bitmapFromImageData(context.getImageData(0, 0, width, HEIGHT))
}

/** Writes text, and makes it smaller if it is wider than `maxWidth`. */
export function write(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  { maxWidth = Infinity, weight = 700, family = SANS } = {},
): void {
  context.font = `${weight} ${size}px ${family}`
  const width = context.measureText(text).width
  if (width > maxWidth) context.font = `${weight} ${(size * maxWidth) / width}px ${family}`
  context.fillText(text, x, y)
}

/** A repeatable random number generator, from 0 up to 1. */
export function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}
