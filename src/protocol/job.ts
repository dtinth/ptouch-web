import type { Bitmap } from './bitmap.ts'
import * as command from './commands.ts'
import { HEAD_DOTS, HEAD_TO_CUTTER_DOTS, LINE_BYTES, type Tape } from './tape.ts'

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

/** The largest {@link LabelOptions.cutOffset}, either way. No label with its margins is shorter. */
export const MAX_CUT_OFFSET = LIMITS.normal.minLength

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
  /**
   * Corrects a printer that cuts in the wrong place. If it cuts 5 dots early, set 5. If it cuts late,
   * use a negative number. These are normal dots (1/180 inch) in high resolution too, because they
   * belong to the printer and not to the label. Default: 0.
   *
   * It moves the end of each page, so a page can hold a few lines of the label after it. The blank
   * line that the printer adds between two pages moves along: it is only invisible if `margin` is at
   * least as long as the offset.
   */
  cutOffset?: number
}

export interface JobOptions extends LabelOptions {
  tape: Tape
}

interface PageOptions extends JobOptions {
  /** Position of this label in the job, from 0. */
  index: number
  /** Labels in the job. */
  total: number
}

/** The bytes that start every job: they clear whatever the printer was doing. */
export function encodeReset(): Uint8Array {
  return concat([command.invalidate(), command.initialize()])
}

/**
 * The bytes for each label of a job, from its settings to its print command. They follow
 * {@link encodeReset}. Send one, and wait until the printer has printed it before you send the next.
 */
export function* encodePages(
  labels: readonly Bitmap[],
  options: JobOptions,
): Generator<Uint8Array, void> {
  for (const label of labels) checkLabel(label, options.tape, options)
  const total = labels.length
  const { compress = true, cut = 'each', highResolution = false } = options
  const { margin = limitsOf(options).defaultMargin } = options
  const offset = (options.cutOffset ?? 0) * (highResolution ? 2 : 1)

  // With an offset, a page no longer ends where its label ends. So the margins at a cut become blank
  // lines, and only what stays blank at both ends of every page is left to the printer.
  const printerMargin = Math.max(0, margin - Math.abs(offset))
  // How much later than its label each page ends. The tape before the first label and after the last
  // is blank: there is nothing to print early, and nothing but the margin to leave out.
  const shiftAfter = (index: number): number => {
    if (index === total - 1) return Math.max(offset, -margin)
    if (cut === 'end') return 0
    return index < 0 ? Math.min(offset, margin) : offset
  }
  const block = (index: number): Uint8Array[] =>
    index >= 0 && index < total ? withMargins(labels[index]!, options) : []

  let previous: Uint8Array[] = []
  let current = block(0)
  for (let index = 0; index < total; index++) {
    const next = block(index + 1)
    const [start, end] = [shiftAfter(index - 1), shiftAfter(index)]
    const lines = [
      ...(start < 0 ? lastLines(previous, -start) : []),
      ...current.slice(Math.max(0, start), current.length + Math.min(0, end)),
      ...(end > 0 ? firstLines(next, end) : []),
    ].slice(printerMargin, -printerMargin || undefined)
    yield concat([
      ...pageSettings(lines.length, { ...options, margin: printerMargin, index, total }),
      ...lines.map(compress ? command.compressedRasterLine : command.rasterLine),
      index === total - 1 ? command.printLastPage() : command.printPage(),
    ])
    previous = current
    current = next
  }
}

/** Raster lines for a label with its margins, and as long as the printer needs it. */
function withMargins(label: Bitmap, options: JobOptions): Uint8Array[] {
  const { minLength, defaultMargin } = limitsOf(options)
  const { margin = defaultMargin, cut = 'each', cutOffset = 0, highResolution = false } = options
  const lines = [...blankLines(margin), ...rasterLines(label, options.tape)]
  // The printer lengthens a label that is too short to cut. That would tear a page with a part of the
  // next label apart, so do it here.
  const shortest =
    cutOffset !== 0 && cut === 'each' ? HEAD_TO_CUTTER_DOTS * (highResolution ? 2 : 1) : minLength
  lines.push(...blankLines(Math.max(margin, shortest - lines.length)))
  return lines
}

const blankLines = (count: number): Uint8Array[] =>
  Array.from({ length: count }, () => new Uint8Array(LINE_BYTES))

const firstLines = (lines: Uint8Array[], count: number): Uint8Array[] =>
  lines.length > 0 ? lines.slice(0, count) : blankLines(count)

const lastLines = (lines: Uint8Array[], count: number): Uint8Array[] =>
  lines.length > 0 ? lines.slice(-count) : blankLines(count)

/**
 * A whole job as one block of bytes, for writing to a file or a raw port. Send only short jobs this
 * way: a real PT-P710BT printed garbage on the sixth label of a batch that came all at once.
 * `PTouchPrinter` waits for each page to finish, as Brother asks.
 */
export function encodeJob(labels: readonly Bitmap[], options: JobOptions): Uint8Array {
  return concat([encodeReset(), ...encodePages(labels, options)])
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
  const { margin = defaultMargin, cutOffset = 0, highResolution = false } = options
  if (!Number.isInteger(width) || !Number.isInteger(height) || data.length !== width * height) {
    throw new RangeError(`A ${width} × ${height} label can't have ${data.length} dots`)
  }
  if (!Number.isInteger(margin) || margin < 0 || margin > maxMargin) {
    throw new RangeError(`The margin must be 0 to ${maxMargin} whole dots, not ${margin}`)
  }
  if (!Number.isInteger(cutOffset) || Math.abs(cutOffset) > MAX_CUT_OFFSET) {
    throw new RangeError(
      `The cut offset must be -${MAX_CUT_OFFSET} to ${MAX_CUT_OFFSET} whole dots, not ${cutOffset}`,
    )
  }
  if (height !== tape.printableDots) {
    throw new RangeError(
      `The label is ${height} dots tall, but ${tape.widthMm} mm tape prints ${tape.printableDots}`,
    )
  }
  if (width === 0) throw new RangeError('The label is empty')
  const length = width + 2 * margin + Math.abs(cutOffset) * (highResolution ? 2 : 1)
  if (length > maxLength) {
    const extras = cutOffset === 0 ? 'its margins' : 'its margins and the cut offset'
    throw new RangeError(
      `The label is ${length} dots long with ${extras}. The most is ${maxLength}`,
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
