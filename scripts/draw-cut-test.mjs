// Draws the three images of the cut test: docs/cut-test/*.png. Run it with `node scripts/draw-cut-test.mjs`.
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
const page = await browser.newPage()
const images = await page.evaluate(() => {
  const HEIGHT = 128 // the print area of 24 mm tape
  const [LOWEST, ROWS, PITCH, TOP] = [-3, 15, 8, 8] // TOP is the middle of the first row
  const values = Array.from({ length: ROWS }, (_, row) => row + LOWEST)
  // The second cut has them the other way up. If a cut is not square, one reading is then too high
  // and the other too low.
  const upsideDown = values.toReversed()
  const BAR = 32

  function draw(width, before, after, words) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = HEIGHT
    const c = canvas.getContext('2d')
    c.fillStyle = 'white'
    c.fillRect(0, 0, width, HEIGHT)
    c.fillStyle = 'black'
    c.textBaseline = 'middle'

    // A bar crosses the cut if the cut is at least as many dots early as its number says. So the bar
    // of 1 goes up to the last dot of its label, and those of 0 and less go on in the next one.
    for (const [row, value] of (after ?? []).entries()) {
      c.fillRect(width - BAR, TOP + row * PITCH - 3, BAR - Math.max(0, value - 1), 6)
    }
    for (const [row, value] of (before ?? []).entries()) {
      if (value <= 0) c.fillRect(0, TOP + row * PITCH - 3, 1 - value, 6)
    }
    // The numbers take turns in two columns, so that they can be twice as tall as a bar.
    c.font = 'bold 15px sans-serif'
    c.textAlign = 'center'
    const number = (value, row, x) => {
      c.fillText(String(value).replace('-', '−'), x, TOP + row * PITCH + 1)
    }
    for (const [row, value] of (before ?? []).entries()) {
      const far = row % 2 === 1
      c.fillRect(17, TOP + row * PITCH, far ? 34 : 4, 1)
      number(value, row, far ? 63 : 34)
    }
    for (const [row, value] of (after ?? []).entries()) {
      const far = row % 2 === 1
      const end = width - BAR
      c.fillRect(end - (far ? 38 : 4), TOP + row * PITCH, far ? 38 : 4, 1)
      number(value, row, end - (far ? 51 : 18))
    }

    c.textAlign = 'left'
    const left = before ? 88 : 12
    for (const { text, y, size, weight = 700 } of words) {
      c.font = `${weight} ${size}px sans-serif`
      c.fillText(text, left, y)
    }
    const pixels = c.getImageData(0, 0, width, HEIGHT)
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data.fill(pixels.data[i] < 128 ? 0 : 255, i, i + 3) // no gray
    }
    c.putImageData(pixels, 0, 0)
    return canvas.toDataURL('image/png').split(',')[1]
  }

  const rule = [
    { text: '← The highest number', y: 40, size: 20 },
    { text: 'with black at this edge', y: 66, size: 20 },
    { text: 'is your cut offset.', y: 92, size: 20 },
  ]
  return [
    draw(350, undefined, values, [
      { text: 'Cut test', y: 36, size: 38 },
      { text: 'Print all 3 with', y: 74, size: 20, weight: 400 },
      { text: 'margin 0, cut offset 0.', y: 98, size: 20, weight: 400 },
    ]),
    draw(450, values, upsideDown, rule),
    draw(350, upsideDown, undefined, rule),
  ]
})
await browser.close()
for (const [index, image] of images.entries()) {
  await writeFile(
    new URL(`../docs/cut-test/cut-test-${index + 1}.png`, import.meta.url),
    Buffer.from(image, 'base64'),
  )
}
