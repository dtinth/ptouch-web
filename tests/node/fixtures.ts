import type { Bitmap } from '../../src/index.ts'

/** Reads bytes from text such as `1B 40`. `5A*3` repeats a byte. */
export function hex(text: string): Uint8Array {
  const bytes = text
    .trim()
    .split(/\s+/)
    .flatMap((token) => {
      const [byte, count = '1'] = token.split('*')
      return Array.from<number>({ length: Number(count) }).fill(Number.parseInt(byte!, 16))
    })
  return Uint8Array.from(bytes)
}

/** Draws a bitmap from text: `#` prints and everything else doesn't. */
export function draw(...rows: string[]): Bitmap {
  const width = rows[0]!.length
  const data = Uint8Array.from(rows.flatMap((row) => Array.from(row, (c) => (c === '#' ? 1 : 0))))
  return { width, height: rows.length, data }
}

/** A repeatable random label. */
export function noise(width: number, height: number, seed = 1): Bitmap {
  let state = seed
  const data = Uint8Array.from({ length: width * height }, () => {
    state = (Math.imul(state, 48271) >>> 0) % 0x7fffffff
    return state & 1
  })
  return { width, height, data }
}

/** A label with no dots. */
export function blank(width: number, height: number): Bitmap {
  return { width, height, data: new Uint8Array(width * height) }
}

/**
 * The test page that Brother's driver sends to a 24 mm printer, from section 2.2.2 (page 10) of the
 * manual: the whole first page, up to the start of the second. The picture there is of a PT-P750W, so
 * it has half cut and `ESC i A`. It shows only 52 of the 100 bytes of "invalidate".
 *
 * Checked: the picture has 681 `5A` bytes after the first raster line, and 682 lines is what the
 * print information command (`AA 02`) says.
 */
export const DRIVER_PAGE_P750W = hex(`
  00*52 1B 40 1B 69 61 01
  1B 69 55 4A 00 0C 70 54 D2 7D 66 00 00 00 02 00 00 00
  1B 69 7A 84 00 18 00 AA 02 00 00 00 00
  1B 69 4D 40 1B 69 41 01 1B 69 4B 0C 1B 69 64 0E 00 4D 02
  47 02 00 F1 00 5A*681 0C
`)

const JOB_ID_P710BT = '1B 69 55 4A 00 0C F4 4D 30 E6 B0 A6 00 00 21 00 00 00'

/**
 * The settings that Brother's driver sends to a PT-P710BT before each of the two pages of its test
 * page, from section 2.2.3 (page 11) of the manual. The picture there leaves out most of the raster
 * data, so only the settings are here.
 */
export const DRIVER_SETTINGS_P710BT = {
  start: hex('00*100 1B 40'),
  jobId: hex(JOB_ID_P710BT),
  page1: hex(`
    1B 69 61 01 1B 69 21 01 ${JOB_ID_P710BT}
    1B 69 7A 84 00 18 00 AA 02 00 00 00 00
    1B 69 4D 40 1B 69 4B 08 1B 69 64 0E 00 4D 02
  `),
  page2: hex(`
    1B 69 61 01 1B 69 21 01 ${JOB_ID_P710BT}
    1B 69 7A 84 00 18 00 AA 02 00 00 01 00
    1B 69 4D 40 1B 69 4B 08 1B 69 64 0E 00 4D 02
  `),
}

/** What a real PT-P710BT with 24 mm tape sent over Bluetooth on 2026-12-24, one item per read. */
export const RECORDED_PRINT = {
  reply: hex('80 20 42 30 76 30 00*4 18 01 00*12 01 08 00*6'),
  whilePrinting: [
    hex('80 20 42 30 76 30 00*4 18 01 00*3 40 00 00 06 01 00*4 01 08 00*6'),
    hex('80 20 42 30 76 30 00*4 18 01 00*3 40 00 00 06 01 00*4 01 08 00*6'),
    // Two messages in one read.
    hex(`
      80 20 42 30 76 30 00*4 18 01 00*3 40 00 00 01 01 00*4 01 08 00*6
      80 20 42 30 76 30 00*4 18 01 00*3 40 00 00 06 00 00*4 01 08 00*6
    `),
  ],
}
