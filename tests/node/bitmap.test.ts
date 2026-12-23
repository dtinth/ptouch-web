import { describe, expect, it } from 'vite-plus/test'
import {
  bitmapFromImageData,
  dotsToMm,
  HIGH_RESOLUTION_DPI,
  mmToDots,
  padBitmap,
  tapeOfWidth,
} from '../../src/index.ts'
import { draw } from './fixtures.ts'

describe('bitmapFromImageData', () => {
  const image = (...pixels: number[][]) => ({
    width: pixels.length,
    height: 1,
    data: pixels.flat(),
  })

  it('prints dark pixels and leaves out transparent ones', () => {
    const bitmap = bitmapFromImageData(
      image([0, 0, 0, 255], [255, 255, 255, 255], [0, 0, 0, 0], [0, 0, 0, 200], [0, 0, 0, 50]),
    )
    expect(bitmap).toEqual({ width: 5, height: 1, data: Uint8Array.of(1, 0, 0, 1, 0) })
  })

  it('weighs colours as the eye does', () => {
    const pixels = image([255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255])
    expect(bitmapFromImageData(pixels).data).toEqual(Uint8Array.of(1, 0, 1))
  })

  it('uses the threshold', () => {
    const grey = image([100, 100, 100, 255])
    expect(bitmapFromImageData(grey, { threshold: 90 }).data).toEqual(Uint8Array.of(0))
    expect(bitmapFromImageData(grey, { threshold: 110 }).data).toEqual(Uint8Array.of(1))
  })
})

describe('padBitmap', () => {
  it('adds blank columns', () => {
    const padded = padBitmap(draw('#.', '.#'), { start: 1, end: 2 })
    expect(padded).toEqual(draw('.#...', '..#..'))
  })
})

describe('sizes', () => {
  it('converts between millimetres and dots', () => {
    expect(mmToDots(25.4)).toBe(180)
    expect(dotsToMm(180)).toBeCloseTo(25.4)
    expect(mmToDots(25.4, HIGH_RESOLUTION_DPI)).toBe(360)
    expect(dotsToMm(360, HIGH_RESOLUTION_DPI)).toBeCloseTo(25.4)
  })

  it('refuses a tape that does not exist', () => {
    expect(() => tapeOfWidth(36)).toThrow(/No 36 mm tape/)
  })
})
