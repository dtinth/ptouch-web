import { describe, expect, it } from 'vite-plus/test'
import { type Bitmap, type LabelOptions, PTouchError, PTouchPrinter } from '../../src/index.ts'
import { encodePages, tapeOfWidth } from '../../src/protocol/index.ts'
import {
  LABEL_GAP_DOTS,
  type TapePiece,
  type TapeSegment,
  VirtualPrinter,
  type VirtualPrinterOptions,
} from '../../src/virtual/index.ts'
import { noise } from './fixtures.ts'

const tape = tapeOfWidth(24)

async function print(
  labels: Bitmap[],
  options: LabelOptions = {},
  printerOptions: VirtualPrinterOptions = {},
) {
  const device = new VirtualPrinter(printerOptions)
  const printer = await PTouchPrinter.open(device.connect())
  await printer.print(labels, options)
  expect(device.violations).toEqual([])
  return device
}

/** The dots of each column of a piece, two columns for every normal dot, with the gaps marked. */
function columns({ segments }: TapePiece): string[] {
  return segments.flatMap((segment) => {
    const { label, highResolution, gap, margin, length } = segment
    const out: string[] = Array.from({ length: length * 2 }, (_, i) => (i < gap * 2 ? 'gap' : ''))
    if (!label) return out
    for (let x = 0; x < label.width; x++) {
      let column = ''
      for (let y = 0; y < label.height; y++) {
        if (label.data[y * label.width + x]) column += `${y} `
      }
      const at = (gap + margin) * 2 + x * (highResolution ? 1 : 2)
      for (let i = 0; i < (highResolution ? 1 : 2); i++) out[at + i] = column
    }
    return out
  })
}

/** What each label looks like on its own: no gap, and no more blank tape than its margins. */
const withoutGaps = (pieces: readonly TapePiece[]) =>
  pieces.map((piece) => columns(piece).filter((column) => column !== 'gap'))

/** Cropped tape doesn't mark its gap, so take out the columns where the gap must be. */
function withoutGapAt(piece: TapePiece, dot: number | undefined): string[] {
  const all = columns(piece).map((column) => (column === 'gap' ? '' : column))
  if (dot !== undefined) {
    const gap = all.splice(dot * 2, LABEL_GAP_DOTS * 2)
    expect(gap).toEqual(['', ''])
  }
  return all
}

describe('a printer that cuts in the wrong place', () => {
  const labels = [noise(200, 128), noise(180, 128), noise(220, 128)]

  it('puts the end of a label on the next piece when it cuts early', async () => {
    const { pieces } = await print(labels, { margin: 0 }, { cutsEarlyBy: 5 })
    expect(pieces.map((piece) => piece.length)).toEqual([169, 200, 181, 221])
    const [first] = labels as [Bitmap]
    const [end] = pieces[2]!.segments as [TapeSegment]
    expect(end.length).toBe(5)
    expect([...end.label!.data.subarray(0, 5)]).toEqual([...first.data.subarray(195, 200)])
  })

  it('puts the start of the next label on a piece when it cuts late', async () => {
    const { pieces } = await print(labels, { margin: 0 }, { cutsEarlyBy: -5 })
    expect(pieces.map((piece) => piece.length)).toEqual([179, 201, 181, 220])
  })

  it('never cuts off nothing', async () => {
    const device = await print(labels, { chain: true }, { cutsEarlyBy: 5 })
    const printer = await PTouchPrinter.open(device.connect())
    await printer.feedAndCut()
    expect(device.pieces).toHaveLength(4)
    expect(device.held).toEqual([])
  })
})

describe('cutOffset', () => {
  const labels = [noise(400, 128), noise(360, 128), noise(380, 128)]

  it("doesn't change a byte at 0", () => {
    const options = { tape, margin: 20 }
    expect([...encodePages(labels, { ...options, cutOffset: 0 })]).toEqual([
      ...encodePages(labels, options),
    ])
  })

  const cases = [5, 14, 31, -5, -14, -31].flatMap((offset) =>
    [0, 3, 14, 40].flatMap((margin) =>
      [false, true].map((highResolution) => ({ offset, margin, highResolution })),
    ),
  )
  it.each(cases)(
    'undoes cuts that are $offset dots early (margin $margin, high resolution: $highResolution)',
    async ({ offset, margin, highResolution }) => {
      const options = { margin, highResolution }
      const ideal = withoutGaps((await print(labels, options)).pieces)
      const { pieces } = await print(
        labels,
        { ...options, cutOffset: offset },
        { cutsEarlyBy: offset },
      )
      expect(pieces).toHaveLength(4)
      // Blank tape that no data can take away, because it is there before the first line prints, or
      // after the last.
      const marginDots = margin / (highResolution ? 2 : 1)
      const extra = Math.max(0, Math.abs(offset) - marginDots) * 2
      const blank = Array.from({ length: extra }, () => '')

      // Going from page to page adds the gap: after an early cut that is in the next label, and
      // before a late one it is still in the label before.
      const gapIn = (label: number) => {
        if (offset > 0) return label > 0 ? offset : undefined
        return label < 2 ? ideal[label + 1]!.length / 2 + offset : undefined
      }
      const actual = labels.map((_, i) => withoutGapAt(pieces[i + 1]!, gapIn(i)))
      expect(actual[0]).toEqual([...(offset > 0 ? blank : []), ...ideal[1]!])
      expect(actual[1]).toEqual(ideal[2])
      expect(actual[2]).toEqual([...ideal[3]!, ...(offset < 0 ? blank : [])])
    },
  )

  it('keeps labels whole that the printer would lengthen', async () => {
    const short = [noise(20, 128), noise(30, 128)]
    const { pieces } = await print(short, { margin: 0, cutOffset: 5 }, { cutsEarlyBy: 5 })
    expect(pieces.map((piece) => piece.length)).toEqual([169, 179, 175])
    const [, first, second] = pieces.map(columns)
    expect(first!.slice(10).filter(Boolean)).toHaveLength(40)
    expect(second!.filter((column) => column && column !== 'gap')).toHaveLength(60)
  })

  it('moves only the last cut of a strip', async () => {
    const options = { cut: 'end', margin: 0 } as const
    const { pieces: ideal } = await print(labels, options)
    const { pieces } = await print(labels, { ...options, cutOffset: 5 }, { cutsEarlyBy: 5 })
    const blankGaps = (piece: TapePiece) => withoutGapAt(piece, undefined)
    expect(pieces.map(blankGaps)).toEqual(ideal.map(blankGaps))
  })

  it('fits the next job to a label that chain printing left inside', async () => {
    const device = new VirtualPrinter({ cutsEarlyBy: 5 })
    const printer = await PTouchPrinter.open(device.connect())
    await printer.print(labels[0]!, { chain: true, cutOffset: 5 })
    await printer.print(labels[1]!, { cutOffset: 5 })
    expect(device.pieces.map((piece) => piece.length)).toEqual([169, 428, 388])
    const ideal = withoutGaps((await print(labels)).pieces)
    expect(device.pieces.slice(1).map((piece) => withoutGapAt(piece, undefined))).toEqual([
      ideal[1],
      ideal[2],
    ])
  })

  it.each([
    [5, 0, 1],
    [-5, 14, 1],
    // The end of the first label was on the page that failed.
    [-5, 0, 0],
  ])('says where to go on (offset %i, margin %i)', async (cutOffset, margin, resumeFrom) => {
    const device = new VirtualPrinter({
      failPage: (index) => (index === 1 ? { fault: 'cover-open' } : undefined),
    })
    const printer = await PTouchPrinter.open(device.connect())
    const error = await printer.print(labels, { cutOffset, margin }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PTouchError)
    expect(error).toMatchObject({ code: 'cover-open', resumeFrom })
  })
})
