import { describe, expect, it, vi } from 'vite-plus/test'
import { encodeJob, StatusReader, tapeOfWidth } from '../../src/protocol/index.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { blank, DRIVER_PAGE_P750W, hex, noise } from './fixtures.ts'

const tape = tapeOfWidth(24)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('VirtualPrinter', () => {
  it("prints the test page from Brother's manual", async () => {
    const printer = new VirtualPrinter()
    printer.receive(DRIVER_PAGE_P750W)
    await settle()
    expect(printer.pagesPrinted).toBe(1)
    expect(printer.held).toEqual([
      {
        label: blank(682, 128),
        highResolution: false,
        gap: 0,
        margin: 14,
        padding: 0,
        length: 710,
      },
    ])
    // The page was made for a PT-P750W.
    expect(printer.violations).toEqual(['ESC i A is not supported by the PT-P710BT'])
  })

  it('reads a job in pieces of any size', async () => {
    const label = noise(60, 128)
    const job = encodeJob([label], { tape, margin: 0 })
    const printer = new VirtualPrinter()
    for (const byte of job) printer.receive(Uint8Array.of(byte))
    await settle()
    expect(printer.pieces.at(-1)?.segments[0]?.label).toEqual(label)
    expect(printer.violations).toEqual([])
  })

  it("makes a short label as long as the cutter's distance", async () => {
    const printer = new VirtualPrinter()
    printer.receive(encodeJob([noise(50, 128)], { tape }))
    await settle()
    expect(printer.pieces.at(-1)).toMatchObject({ length: 174, segments: [{ padding: 96 }] })
  })

  it('prints a label in high resolution at half the length', async () => {
    const label = noise(401, 128)
    const printer = new VirtualPrinter()
    printer.receive(encodeJob([label], { tape, highResolution: true }))
    await settle()
    expect(printer.pieces.at(-1)).toMatchObject({
      length: 228.5, // 200.5 dots and two margins of 14
      segments: [{ label, highResolution: true, margin: 14, padding: 0 }],
    })
    expect(printer.violations).toEqual([])
  })

  it('goes back to normal resolution for the next job', async () => {
    const printer = new VirtualPrinter()
    printer.receive(encodeJob([noise(400, 128)], { tape, highResolution: true }))
    await settle()
    printer.receive(encodeJob([noise(400, 128)], { tape }))
    await settle()
    expect(printer.pieces.map((piece) => piece.length)).toEqual([174, 228, 174, 428])
  })

  it('prints pages in order when they come all at once', async () => {
    const labels = [noise(300, 128, 1), noise(200, 128, 2), noise(250, 128, 3)]
    const printer = new VirtualPrinter({ msPerLine: 0.05 })
    printer.receive(encodeJob(labels, { tape }))
    await vi.waitFor(() => expect(printer.pagesPrinted).toBe(3))
    expect(printer.pieces.slice(1).map((piece) => piece.segments[0]!.label)).toEqual(labels)
    const early = 'A page was sent while the printer was printing'
    expect(printer.violations).toEqual([early, early])
  })

  it('refuses a job for another tape until it is repaired', async () => {
    const printer = new VirtualPrinter({ tape: tapeOfWidth(12) })
    const { incoming } = printer.connect()
    printer.receive(encodeJob([noise(200, 128)], { tape }))
    const reader = new StatusReader()
    for await (const chunk of incoming) {
      expect(reader.push(chunk)).toMatchObject([{ type: 'error', faults: ['wrong-tape'] }])
      break
    }
    expect(printer.pagesPrinted).toBe(0)
  })

  it.each([
    ['a wrong line count', '1B 69 61 01 1B 69 7A 84 00 18 00 02 00*5 4D 02 5A 1A', /Expected 2/],
    ['Z without compression', '1B 69 61 01 1B 69 7A 84 00 18 00 01 00*5 5A 1A', /Z needs/],
    ['no raster mode', '1B 69 7A 84 00 18 00 01 00*5 4D 02 5A 1A', /raster mode/],
    ['a short line', '1B 69 61 01 47 04 00 01 02 03 04', /4 bytes/],
    ['a wrong page number', '1B 69 7A 84 00 18 00 01 00*3 01 00', /n9 is 1 on page 1/],
    ['another command mode', '1B 69 61 03', /Command mode 3/],
    ['a reserved compression mode', '4D 01', /reserved/],
    ['an unknown command', '1B 69 99', /ESC i 0x99/],
    ['a stray byte', '42', /0x42/],
  ])('notices %s', (_, bytes, message) => {
    const printer = new VirtualPrinter()
    printer.receive(hex(bytes))
    expect(printer.violations).toEqual(expect.arrayContaining([expect.stringMatching(message)]))
  })

  it('notices data that comes while it prints', () => {
    const printer = new VirtualPrinter({ msPerLine: 1 })
    printer.receive(encodeJob([noise(50, 128)], { tape }))
    printer.receive(hex('1B 69 53'))
    expect(printer.violations).toEqual(['Data was sent while the printer was printing'])
  })
})
