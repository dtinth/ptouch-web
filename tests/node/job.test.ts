import { describe, expect, it } from 'vite-plus/test'
import {
  type Bitmap,
  type LabelOptions,
  bitmapFromRasterLines,
  commands,
  encodeJob,
  encodePages,
  rasterLines,
  TAPES,
  tapeOfWidth,
} from '../../src/protocol/index.ts'
import { blank, draw, DRIVER_PAGE_P750W, DRIVER_SETTINGS_P710BT, hex, noise } from './fixtures.ts'

const tape = tapeOfWidth(24)

/** Finds `part` in `whole`. Returns its position or -1. */
function indexOf(whole: Uint8Array, part: Uint8Array): number {
  return Buffer.from(whole).indexOf(part)
}

/** Removes the first match of `part`, or fails. */
function without(whole: Uint8Array, part: Uint8Array): Uint8Array {
  const at = indexOf(whole, part)
  expect(at).toBeGreaterThanOrEqual(0)
  return Uint8Array.from([...whole.subarray(0, at), ...whole.subarray(at + part.length)])
}

/** Swaps the first match of `from` for `to`, or fails. */
function swap(whole: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array {
  const at = indexOf(whole, from)
  expect(at).toBeGreaterThanOrEqual(0)
  return Uint8Array.from([...whole.subarray(0, at), ...to, ...whole.subarray(at + from.length)])
}

describe("against the test page in Brother's manual", () => {
  // This library asks for progress messages. The driver turns them off.
  const notifyOff = hex('1B 69 21 01')
  const notifyOn = hex('1B 69 21 00')

  it('sends the same settings to a PT-P710BT as the driver, page by page', () => {
    const { start, jobId, page1, page2 } = DRIVER_SETTINGS_P710BT
    const expectedPage = (driver: Uint8Array) => swap(without(driver, jobId), notifyOff, notifyOn)
    const label = blank(682, 128)
    const ours = encodeJob([label, label], { tape })

    const first = [...start, ...expectedPage(page1), ...hex('5A*682 0C')]
    const second = [...expectedPage(page2), ...hex('5A*682 1A')]
    expect(ours).toEqual(Uint8Array.from([...first, ...second]))
  })

  it('sends the same raster data as the whole page that the manual shows', () => {
    const driverRaster = DRIVER_PAGE_P750W.subarray(indexOf(DRIVER_PAGE_P750W, hex('4D 02')))
    const [page] = [...encodePages([blank(682, 128), blank(682, 128)], { tape })] as [Uint8Array]
    const ourRaster = page.subarray(indexOf(page, hex('4D 02')))
    // The driver writes the first blank line in the long form.
    expect(ourRaster).toEqual(swap(driverRaster, hex('47 02 00 F1 00'), hex('5A')))
  })
})

function onlyPage(label: Bitmap, options: LabelOptions = {}): Uint8Array {
  return [...encodePages([label], { tape, ...options })][0]!
}

describe('encodePages', () => {
  const page = (options = {}) => onlyPage(blank(100, 128), options)

  it('cuts after each label by default', () => {
    expect(indexOf(page(), commands.autoCut(true))).toBeGreaterThan(0)
    expect(
      indexOf(page(), commands.advancedModes({ chain: false, highResolution: false })),
    ).toBeGreaterThan(0)
  })

  it('turns the options into settings', () => {
    const bytes = page({ cut: 'end', chain: true, margin: 300, compress: false })
    expect(indexOf(bytes, hex('1B 69 4D 00'))).toBeGreaterThan(0)
    expect(indexOf(bytes, hex('1B 69 4B 00'))).toBeGreaterThan(0)
    expect(indexOf(bytes, hex('1B 69 64 2C 01'))).toBeGreaterThan(0)
    expect(indexOf(bytes, hex('4D 00'))).toBeGreaterThan(0)
  })

  it('sends whole lines, blank ones too, without compression', () => {
    const bytes = page({ compress: false })
    expect(bytes.subarray(-1901)).toEqual(
      hex(`${Array.from({ length: 100 }, () => '47 10 00 00*16').join(' ')} 1A`),
    )
  })

  it('sends a line that would grow as one plain run of 17 bytes', () => {
    const line = hex('00 00 01 02 02 03 04 04 05 06 06 07 08 08 09 0A')
    const command = commands.compressedRasterLine(line)
    expect(command).toEqual(Uint8Array.from([0x47, 17, 0, 15, ...line]))
  })

  it('makes a very short label as long as Brother allows', () => {
    const bytes = onlyPage(blank(1, 128), { margin: 0 })
    expect(bytes.subarray(-32)).toEqual(hex('5A*31 1A'))
  })

  it.each([
    ['the wrong height', blank(100, 112), {}, /112 dots tall, but 24 mm tape prints 128/],
    ['no length', blank(0, 128), {}, /empty/],
    ['too much length', blank(7059, 128), {}, /7087 dots long/],
    ['a negative margin', blank(100, 128), { margin: -1 }, /margin/],
    ['a margin over 127 mm', blank(100, 128), { margin: 901 }, /margin/],
    ['a cut offset over 31 dots', blank(100, 128), { cutOffset: -32 }, /-31 to 31 whole dots/],
    ['a cut offset between dots', blank(100, 128), { cutOffset: 1.5 }, /whole dots/],
    ['no room for the cut offset', blank(7058, 128), { cutOffset: 1 }, /7087 dots long.*offset/],
    ['missing dots', { width: 100, height: 128, data: new Uint8Array(5) }, {}, /5 dots/],
  ])('refuses a label with %s', (_, label, options, message) => {
    expect(() => onlyPage(label, options)).toThrow(message)
  })
})

describe('high resolution', () => {
  const page = (width: number, options = {}) =>
    onlyPage(blank(width, 128), { highResolution: true, ...options })

  it('turns the mode on next to chain printing', () => {
    expect(indexOf(page(100), hex('1B 69 4B 48'))).toBeGreaterThan(0)
    expect(indexOf(page(100, { chain: true }), hex('1B 69 4B 40'))).toBeGreaterThan(0)
  })

  it("follows Brother's own limits, whose shortest label isn't twice the normal one", () => {
    expect(indexOf(page(100), hex('1B 69 64 1C 00'))).toBeGreaterThan(0) // 28 dots are 2 mm
    expect(page(1, { margin: 0 }).subarray(-61)).toEqual(hex('5A*60 1A'))
    expect(() => page(14_116)).not.toThrow()
    expect(() => page(14_117)).toThrow(/14173 dots long/)
    expect(() => page(100, { margin: 1800 })).not.toThrow()
    expect(() => page(100, { margin: 1801 })).toThrow(/margin/)
  })
})

describe('rasterLines', () => {
  it('sends the left column first, with the top dot in the highest bit', () => {
    const narrow = tapeOfWidth(3.5) // 24 dots, after 52 blank ones
    const label = draw('#..', ...Array.from({ length: 22 }, () => '...'), '..#')
    const lines = rasterLines(label, narrow)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toEqual(hex('00*6 08 00*9')) // dot 52
    expect(lines[1]).toEqual(hex('00*16'))
    expect(lines[2]).toEqual(hex('00*9 10 00*6')) // dot 75
  })

  it.each(TAPES)('fits $widthMm mm tape', (each) => {
    expect(each.printableDots + 2 * each.sideMargin).toBe(128)
    const label = noise(50, each.printableDots)
    expect(bitmapFromRasterLines(rasterLines(label, each), each)).toEqual(label)
  })
})
