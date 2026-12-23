import { describe, expect, it } from 'vite-plus/test'
import { packBits, unpackBits } from '../../src/protocol/index.ts'
import { hex, noise } from './fixtures.ts'

describe('packBits', () => {
  it("matches the example in Brother's manual, page 35", () => {
    const line = hex('00*20 22 22 23 BA BF A2 22 2B')
    expect(packBits(line)).toEqual(hex('ED 00 FF 22 05 23 BA BF A2 22 2B'))
  })

  it("packs a blank line as Brother's driver does", () => {
    expect(packBits(hex('00*16'))).toEqual(hex('F1 00'))
  })

  it('reads a line that the driver packed', () => {
    expect(unpackBits(hex('F6 00 04 16 99 6C 98 6C'))).toEqual(hex('00*11 16 99 6C 98 6C'))
  })

  it.each([
    ['nothing', new Uint8Array()],
    ['one byte', hex('01')],
    ['a run of 128', hex('07*128')],
    ['a run of 129', hex('07*129')],
    ['200 different bytes', Uint8Array.from({ length: 200 }, (_, i) => i)],
    ['pairs', hex('01 01 02 02 03 03')],
    ['noise', noise(1000, 1).data],
  ])('gets %s back', (_, input) => {
    expect(unpackBits(packBits(input))).toEqual(input)
  })

  it('never uses the header 0x80, which means "do nothing"', () => {
    const packed = packBits(hex('07*300'))
    expect(packed.filter((_, i) => i % 2 === 0)).not.toContain(0x80)
    expect(unpackBits(hex('80 00 07'))).toEqual(hex('07'))
  })

  it.each(['05 01 02', 'FF'])('rejects data that is cut short: %s', (data) => {
    expect(() => unpackBits(hex(data))).toThrow(RangeError)
  })
})
