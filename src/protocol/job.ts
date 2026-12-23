import type { Bitmap } from './bitmap.ts'
import * as command from './commands.ts'
import { HEAD_DOTS, LINE_BYTES, type Tape } from './tape.ts'

/** What Brother documents for one resolution, in dots along the tape. */
export interface Limits {
  /** The shortest label, margins included: about 4.3 mm. */
  readonly minLength: number
  /** The longest label, margins included: 1 metre. */
  readonly maxLength: number
  /** The smallest documented margin: 2 mm at each end. */
  readonly defaultMargin: number
  /** The largest margin: 127 mm at each end. */
  readonly maxMargin: number
}

/** From sections 2.3.3 and 2.3.4 of Brother's manual. */
export const LIMITS: Readonly<Record<'normal' | 'high', Limits>> = {
  normal: { minLength: 31, maxLength: 7086, defaultMargin: 14, maxMargin: 900 },
  high: { minLength: 60, maxLength: 14172, defaultMargin: 28, maxMargin: 1800 },
}

const limitsOf = ({ highResolution = false }: LabelOptions): Limits =>
  highResolution ? LIMITS.high : LIMITS.normal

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
   * Blank dots before and after each label. Default: 14, or 28 in high resolution. Both are 2 mm,
   * the least that Brother documents. A PT-P710BT also accepts 0.
   */
  margin?: number
  /**
   * Prints 360 dots per inch along the tape instead of 180. A label then needs twice the `width` for
   * the same length. Its height stays the same, because that is the print head. Default: `false`.
   */
  highResolution?: boolean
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
  const { tape, index, total, compress = true } = options
  checkLabel(label, tape, options)
  const { minLength, defaultMargin } = limitsOf(options)
  const { margin = defaultMargin } = options
  const lines = rasterLines(label, tape)
  while (lines.length + 2 * margin < minLength) lines.push(new Uint8Array(LINE_BYTES))
  return concat([
    ...pageSettings(lines.length, options),
    ...lines.map(compress ? command.compressedRasterLine : command.rasterLine),
    index === total - 1 ? command.printLastPage() : command.printPage(),
  ])
}

/**
 * A whole job as one block of bytes, for writing to a file or a raw port. Send only short jobs this
 * way: a real PT-P710BT printed garbage on the sixth label of a batch that came all at once.
 * `PTouchPrinter` waits for each page to finish, as Brother asks.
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
export function checkLabel(label: Bitmap, tape: Tape, options: LabelOptions = {}): void {
  const { width, height, data } = label
  const { maxLength, defaultMargin, maxMargin } = limitsOf(options)
  const { margin = defaultMargin } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || data.length !== width * height) {
    throw new RangeError(`A ${width} × ${height} label can't have ${data.length} dots`)
  }
  if (!Number.isInteger(margin) || margin < 0 || margin > maxMargin) {
    throw new RangeError(`The margin must be 0 to ${maxMargin} whole dots, not ${margin}`)
  }
  if (height !== tape.printableDots) {
    throw new RangeError(
      `The label is ${height} dots tall, but ${tape.widthMm} mm tape prints ${tape.printableDots}`,
    )
  }
  if (width === 0) throw new RangeError('The label is empty')
  if (width + 2 * margin > maxLength) {
    throw new RangeError(
      `The label is ${width + 2 * margin} dots long with its margins. The most is ${maxLength}`,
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
  const { highResolution = false, margin = limitsOf(options).defaultMargin } = options
  return [
    command.rasterMode(),
    command.statusNotifications(true),
    command.printInformation({ tapeCode: tape.code, lines, firstPage: index === 0 }),
    command.autoCut(cut === 'each'),
    command.advancedModes({ chain, highResolution }),
    command.margin(margin),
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
