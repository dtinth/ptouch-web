import type { Bitmap } from '../../src/index.ts'
import { HEIGHT, paint, random, write } from './paint.ts'

/** Draws a small round bird. `wing` goes from -1 (down) to 1 (up). */
export function drawBird(c: CanvasRenderingContext2D, x: number, y: number, wing: number): void {
  c.beginPath()
  c.ellipse(x, y, 34, 22, -0.15, 0, Math.PI * 2) // body
  c.fill()
  c.beginPath()
  c.arc(x + 30, y - 18, 16, 0, Math.PI * 2) // head
  c.fill()
  c.beginPath()
  c.moveTo(x + 42, y - 24)
  c.lineTo(x + 56, y - 14)
  c.lineTo(x + 42, y - 10) // beak
  c.fill()
  c.beginPath()
  c.moveTo(x - 26, y - 6)
  c.lineTo(x - 58, y + 8)
  c.lineTo(x - 28, y + 14) // tail
  c.fill()
  c.beginPath()
  c.moveTo(x - 14, y - 6)
  c.quadraticCurveTo(x - 34, y - wing * 48, x - 8, y - wing * 46)
  c.quadraticCurveTo(x + 6, y - wing * 20, x + 14, y - 4) // wing
  c.fill()
}

export const FRAME_COUNT = 8

/** One page of a flip-book. The ground, with its marks, stays still if all cuts are even. */
export function flipBookFrame(index: number): Bitmap {
  const width = 146 // with 2 mm margins, exactly the shortest tape that the cutter can cut
  const turn = (index / FRAME_COUNT) * Math.PI * 2
  return paint(width, (c) => {
    const wing = Math.cos(turn)
    drawBird(c, 74, 62 + 7 * wing, wing)
    c.fillStyle = 'white'
    c.beginPath()
    c.arc(108, 40 + 7 * wing, 4, 0, Math.PI * 2) // eye
    c.fill()
    c.fillStyle = 'black'
    c.fillRect(0, 116, width, 2)
    for (let x = 0; x < width; x += 24) c.fillRect(x, 110, 2, 8)
    write(c, String(index + 1), 4, 10, 13)
  })
}

/** Dots between a point and its copy. Eyes that look this far apart see the picture. */
const PERIOD = 88
const DEPTH = 10

/**
 * A random-dot picture that hides the bird. It is noise, which is the worst thing to compress, and
 * one lost or shifted line leaves a visible seam.
 */
export function magicEye(): Bitmap {
  const width = 760
  const hidden = paint(width, (c) => {
    c.translate(width / 2, 74)
    c.scale(1.7, 1.05)
    drawBird(c, 0, 0, 0.9)
  })
  const next = random(24)
  const data = new Uint8Array(width * HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const raised = hidden.data[row + x] ? DEPTH : 0
      const copyOf = x - PERIOD + raised
      data[row + x] = copyOf >= 0 ? data[row + copyOf]! : next() < 0.5 ? 1 : 0
    }
  }
  return { width, height: HEIGHT, data }
}
