import type { Bitmap } from './bitmap.ts'
import * as command from './commands.ts'
import { HEAD_DOTS, LINE_BYTES, type Tape } from './tape.ts'

/** The shortest label that Brother documents, margins included: 4.4 mm. */
export const MIN_LABEL_DOTS = 31
/** The longest label that Brother documents, margins included: 1 metre. */
export const MAX_LABEL_DOTS = 7086
/** Brother's smallest documented margin: 2 mm at each end. */
export const DEFAULT_MARGIN_DOTS = 14
/** Brother's largest documented margin: 127 mm at each end. */
export const MAX_MARGIN_DOTS = 900

export interface LabelOptions {
  /**
   * - `'each'` (default): cut after every label.
   * - `'end'`: print the labels as one strip and cut once, after the last.
   */
  cut?: 'each' | 'end'
  /**
   * Leaves the last label inside the printer, uncut. The next job pushes it out, so that job starts
   * without about 25 mm of blank tape. Default: `false`.
   */
  chain?: boolean
  /**
   * Blank dots before and after each label. Default: 14, which is 2 mm and the least that Brother
   * documents. A PT-P710BT also accepts 0.
   */
  margin?: number
  /** Sends the picture compressed. Default: `true`. */
  compress?: boolean
}

export interface PageOptions extends LabelOptions {
  tape: Tape
  /** Position of this label in the job, from 0. */
  index: number
  /** Labels in the job. */
  total: number
}

/** The bytes that start every job: they clear whatever the printer was doing. */
export function encodeReset(): Uint8Array {
  return concat([command.invalidate(), command.initialize()])
}

/** The bytes for one label, from its settings to its print command. */
export function encodePage(label: Bitmap, options: PageOptions): Uint8Array {
  const { tape, index, total, margin = DEFAULT_MARGIN_DOTS, compress = true } = options
  checkLabel(label, tape, margin)
  const lines = rasterLines(label, tape)
  while (lines.length + 2 * margin < MIN_LABEL_DOTS) lines.push(new Uint8Array(LINE_BYTES))
  return concat([
    ...pageSettings(lines.length, options),
    ...lines.map(compress ? command.compressedRasterLine : command.rasterLine),
    index === total - 1 ? command.printLastPage() : command.printPage(),
  ])
}

/**
 * A whole job as one block of bytes, for writing to a file or a raw port. `PTouchPrinter` sends one
 * page at a time instead, because Brother asks senders to wait for each page to finish.
 */
export function encodeJob(
  labels: readonly Bitmap[],
  options: LabelOptions & { tape: Tape },
): Uint8Array {
  const total = labels.length
  const pages = labels.map((label, index) => encodePage(label, { ...options, index, total }))
  return concat([encodeReset(), ...pages])
}

/**
 * An empty page that feeds the tape past the cutter and cuts it. It pushes out a label that chain
 * printing left inside.
 */
export function encodeFeedAndCut(tape: Tape): Uint8Array {
  return concat([
    ...pageSettings(0, { tape, index: 0, total: 1, cut: 'each', chain: false }),
    command.printLastPage(),
  ])
}

/** Throws a `RangeError` if a label can't be printed on this tape. */
export function checkLabel(label: Bitmap, tape: Tape, margin = DEFAULT_MARGIN_DOTS): void {
  const { width, height, data } = label
  if (!Number.isInteger(width) || !Number.isInteger(height) || data.length !== width * height) {
    throw new RangeError(`A ${width} × ${height} label can't have ${data.length} dots`)
  }
  if (!Number.isInteger(margin) || margin < 0 || margin > MAX_MARGIN_DOTS) {
    throw new RangeError(`The margin must be 0 to ${MAX_MARGIN_DOTS} whole dots, not ${margin}`)
  }
  if (height !== tape.printableDots) {
    throw new RangeError(
      `The label is ${height} dots tall, but ${tape.widthMm} mm tape prints ${tape.printableDots}`,
    )
  }
  if (width === 0) throw new RangeError('The label is empty')
  if (width + 2 * margin > MAX_LABEL_DOTS) {
    throw new RangeError(
      `The label is ${width + 2 * margin} dots long with its margins. The most is ${MAX_LABEL_DOTS}`,
    )
  }
}

/** Turns a label into raster lines: one line of head dots per column, left column first. */
export function rasterLines(label: Bitmap, tape: Tape): Uint8Array[] {
  const lines: Uint8Array[] = []
  for (let x = 0; x < label.width; x++) {
    const line = new Uint8Array(LINE_BYTES)
    for (let y = 0; y < label.height; y++) {
      if (!label.data[y * label.width + x]) continue
      const dot = tape.sideMargin + y
      line[dot >> 3]! |= 0x80 >> (dot & 7)
    }
    lines.push(line)
  }
  return lines
}

/** Reverses {@link rasterLines}. */
export function bitmapFromRasterLines(lines: readonly Uint8Array[], tape: Tape): Bitmap {
  const width = lines.length
  const height = HEAD_DOTS - 2 * tape.sideMargin
  const data = new Uint8Array(width * height)
  for (const [x, line] of lines.entries()) {
    for (let y = 0; y < height; y++) {
      const dot = tape.sideMargin + y
      if (line[dot >> 3]! & (0x80 >> (dot & 7))) data[y * width + x] = 1
    }
  }
  return { width, height, data }
}

function pageSettings(lines: number, options: PageOptions): Uint8Array[] {
  const { tape, index, cut = 'each', chain = false, compress = true } = options
  return [
    command.rasterMode(),
    command.statusNotifications(true),
    command.printInformation({ tapeCode: tape.code, lines, firstPage: index === 0 }),
    command.autoCut(cut === 'each'),
    command.chainPrinting(chain),
    command.margin(options.margin ?? DEFAULT_MARGIN_DOTS),
    command.compression(compress),
  ]
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
