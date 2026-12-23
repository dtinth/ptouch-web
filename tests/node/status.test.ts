import { describe, expect, it } from 'vite-plus/test'
import { parseStatus, StatusReader, tapeOfWidth } from '../../src/protocol/index.ts'
import { hex, RECORDED_PRINT } from './fixtures.ts'

/** The recorded reply with some bytes changed. */
function statusWith(changes: Record<number, number>): Uint8Array {
  const bytes = RECORDED_PRINT.reply.slice()
  for (const [offset, value] of Object.entries(changes)) bytes[Number(offset)] = value
  return bytes
}

describe('parseStatus', () => {
  it('reads a reply from a real PT-P710BT', () => {
    expect(parseStatus(RECORDED_PRINT.reply)).toEqual({
      type: 'reply',
      phase: 'receiving',
      notification: 'none',
      faults: [],
      model: 'PT-P710BT',
      media: {
        tape: tapeOfWidth(24),
        widthCode: 24,
        kind: 'laminated',
        tapeColor: 'white',
        textColor: 'black',
      },
      raw: RECORDED_PRINT.reply,
    })
  })

  it.each([
    [{ 8: 0x01 }, ['no-tape']],
    [{ 8: 0x04 }, ['cutter-jam']],
    [{ 8: 0x08 }, ['low-battery']],
    [{ 8: 0x40 }, ['high-voltage-adapter']],
    [{ 9: 0x01 }, ['wrong-tape']],
    [{ 9: 0x10 }, ['cover-open']],
    [{ 9: 0x20 }, ['overheating']],
    [{ 11: 0xff }, ['incompatible-tape']],
    [{ 19: 0x01, 21: 0x14 }, ['cover-open']],
    [{ 8: 0x05, 9: 0x10 }, ['no-tape', 'cutter-jam', 'cover-open']],
    [{ 18: 0x02 }, ['unknown']],
  ])('reads the faults in %o', (changes, faults) => {
    expect(parseStatus(statusWith(changes)).faults).toEqual(faults)
  })

  it('has no media when there is no tape', () => {
    expect(parseStatus(statusWith({ 10: 0, 11: 0 })).media).toBeNull()
  })

  it("keeps what it doesn't know", () => {
    const status = parseStatus(statusWith({ 4: 0x99, 10: 36, 18: 0x21, 19: 7, 22: 9, 24: 0x99 }))
    expect(status).toMatchObject({
      type: 'unknown',
      phase: 'unknown',
      notification: 'unknown',
      model: undefined,
      media: { tape: undefined, widthCode: 36, tapeColor: 'unknown (0x99)' },
    })
  })

  it('still knows the print area when a compatible cassette reports another kind', () => {
    expect(parseStatus(statusWith({ 11: 0x42 })).media).toMatchObject({
      kind: 'unknown',
      tape: tapeOfWidth(24),
    })
  })

  it('knows no print area for heat-shrink tube', () => {
    expect(parseStatus(statusWith({ 11: 0x11 })).media).toMatchObject({
      kind: 'heat-shrink',
      tape: undefined,
    })
  })

  it('refuses other data', () => {
    expect(() => parseStatus(hex('00*32'))).toThrow(RangeError)
    expect(() => parseStatus(RECORDED_PRINT.reply.subarray(1))).toThrow(RangeError)
  })
})

describe('StatusReader', () => {
  const messages = [...RECORDED_PRINT.whilePrinting]
  const stream = Uint8Array.from(messages.flatMap((chunk) => [...chunk]))
  const types = ['phase-change', 'phase-change', 'printing-completed', 'phase-change']

  it('reads the recorded print, whose last read joins two messages', () => {
    const reader = new StatusReader()
    expect(messages.map((chunk) => reader.push(chunk).map((s) => s.type))).toEqual([
      ['phase-change'],
      ['phase-change'],
      ['printing-completed', 'phase-change'],
    ])
  })

  it.each([1, 2, 5, 31, 33, 100])('reads it in pieces of %i bytes', (size) => {
    const reader = new StatusReader()
    const found: string[] = []
    for (let i = 0; i < stream.length; i += size) {
      found.push(...reader.push(stream.subarray(i, i + size)).map((s) => s.type))
    }
    expect(found).toEqual(types)
  })

  it('skips anything that comes before a message', () => {
    const reader = new StatusReader()
    // The printer's other Bluetooth channel repeats this. The rest looks like the start of a status.
    expect(reader.push(hex('FF 55 02 00 EE 10 80 20 80'))).toEqual([])
    expect(reader.push(RECORDED_PRINT.reply)).toHaveLength(1)
  })
})
