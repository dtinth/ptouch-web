import type { PrinterConnection } from '../connection.ts'
import { bitmapFromRasterLines } from '../protocol/job.ts'
import type { Bitmap } from '../protocol/bitmap.ts'
import { unpackBits } from '../protocol/packbits.ts'
import type { PrinterFault } from '../protocol/status.ts'
import { HEAD_TO_CUTTER_DOTS, LINE_BYTES, type Tape, tapeOfWidth } from '../protocol/tape.ts'

/**
 * Blank tape that a real PT-P710BT feeds between two labels of one job, on top of their margins.
 * Brother's manual doesn't mention it.
 */
export const LABEL_GAP_DOTS = 1

/**
 * A part of a piece of tape: a printed label, or blank tape. Lengths are in normal dots (1/180 inch),
 * whatever the label's resolution is.
 */
export interface TapeSegment {
  /** What is printed, without the margins, or `null` for blank tape. */
  readonly label: Bitmap | null
  /** Whether two dots of {@link label} along the tape are as long as one normal dot. */
  readonly highResolution: boolean
  /** Blank dots before the first margin: {@link LABEL_GAP_DOTS} if it follows another label. */
  readonly gap: number
  /** Blank dots before and after the label. */
  readonly margin: number
  /** Blank dots that the printer adds after the label, because it can't cut shorter tape. */
  readonly padding: number
  /** The whole length in dots, blank parts included. */
  readonly length: number
}

/** A piece of tape that came out of the printer, between two cuts. */
export interface TapePiece {
  readonly tape: Tape
  readonly segments: readonly TapeSegment[]
  /** The whole length in dots. */
  readonly length: number
}

export interface VirtualPrinterOptions {
  /** The loaded tape, or `null` for none. Default: 24 mm. */
  tape?: Tape | null
  /** Simulated time to print one raster line, in milliseconds. Default: 0. */
  msPerLine?: number
  /** Lets a label fail. Called when a page is about to print, with its position from 0. */
  failPage?: (index: number) => PageFailure | undefined
  /**
   * Makes the printer cut this many dots before the end of a label, as a real one may do. If this is
   * negative, it cuts that far into the next label. `LabelOptions.cutOffset` with the same number
   * corrects it. Default: 0.
   */
  cutsEarlyBy?: number
  /** Called with every piece of tape that is cut off. */
  onPiece?: (piece: TapePiece) => void
}

export interface PageFailure {
  fault: PrinterFault
  /** Whether the printer says "printing" first. Default: `true`. */
  afterStart?: boolean
}

interface Settings {
  autoCut: boolean
  mode: number
  chain: boolean
  highResolution: boolean
  margin: number
  compressed: boolean
  notify: boolean
}

interface Page {
  lines: readonly Uint8Array[]
  first: boolean
  last: boolean
  tape: Tape
  settings: Settings
}

const DEFAULTS: Settings = {
  autoCut: false,
  mode: 0,
  chain: true,
  highResolution: false,
  margin: 0,
  compressed: false,
  notify: true,
}

const FAULT_BITS: Partial<Record<PrinterFault, readonly [offset: number, bit: number]>> = {
  'no-tape': [8, 0x01],
  'cutter-jam': [8, 0x04],
  'low-battery': [8, 0x08],
  'high-voltage-adapter': [8, 0x40],
  'wrong-tape': [9, 0x01],
  'cover-open': [9, 0x10],
  overheating: [9, 0x20],
}

/**
 * The printer's side of the protocol, for tests and previews. It reads the same bytes that a real
 * PT-P710BT reads, answers with the same status messages, and keeps what would come out as
 * {@link pieces} of tape.
 *
 * It follows Brother's raster command reference, and what real prints showed. {@link violations} lists everything in the data
 * that the reference doesn't allow.
 */
export class VirtualPrinter {
  /** Pieces that have been cut off, oldest first. */
  readonly pieces: TapePiece[] = []
  /** Breaches of Brother's reference, in words. */
  readonly violations: string[] = []
  /** Pages printed since the printer was made. */
  pagesPrinted = 0

  readonly #options: VirtualPrinterOptions
  readonly #outbox = new Outbox()
  #tape: Tape | null
  #fault: PrinterFault | undefined
  #input: number[] = []
  #settings: Settings = { ...DEFAULTS }
  #rasterMode = false
  #lines: Uint8Array[] = []
  #expectedLines: number | undefined
  #pageInJob = 0
  /** Tape that has left the print head since the last cut. */
  #strip: TapeSegment[] = []
  /** Whether only blank tape lies between the print head and the cutter. */
  #blankAhead = true
  /** Blank dots that already passed the cutter position of the next job, because of a late cut. */
  #fedAhead = 0
  /** Dots of the next label that must still leave the print head before a late cut. */
  #lateCut: number | undefined
  #printing: Promise<void> | undefined

  constructor(options: VirtualPrinterOptions = {}) {
    this.#options = options
    this.#tape = options.tape === undefined ? tapeOfWidth(24) : options.tape
  }

  /** The loaded tape. */
  get tape(): Tape | null {
    return this.#tape
  }

  /** Tape that chain printing left inside, uncut. */
  get held(): readonly TapeSegment[] {
    return this.#blankAhead ? [] : this.#strip
  }

  /** Swaps the tape cassette. `null` takes it out. */
  loadTape(tape: Tape | null): void {
    this.#tape = tape
  }

  /** Breaks something. An error stays until {@link repair}, as on the real printer. */
  break(fault: PrinterFault): void {
    this.#fault = fault
    this.#lines = []
    this.#send(0x02)
  }

  repair(): void {
    this.#fault = undefined
  }

  /** Drops the connection, as if the printer went out of range. */
  disconnect(): void {
    this.#outbox.end(new Error('The virtual printer disconnected'))
  }

  /** Connects to this printer. Only one connection at a time, as with Bluetooth. */
  connect(): PrinterConnection {
    const outbox = this.#outbox
    outbox.reopen()
    return {
      incoming: outbox,
      write: async (data) => {
        if (outbox.ended) throw new Error('The virtual printer is not connected')
        this.receive(data)
        // Like a real buffer: a full page is taken before the next one is allowed.
        await Promise.resolve()
      },
      close: async () => outbox.end(),
    }
  }

  /** Reads bytes from the host. */
  receive(data: Uint8Array): void {
    if (this.#printing && data.some((byte) => byte !== 0)) {
      this.violations.push('Data was sent while the printer was printing')
    }
    for (const byte of data) this.#input.push(byte)
    while (this.#input.length > 0) {
      const used = this.#execute(this.#input)
      if (used === 0) return
      this.#input.splice(0, used)
    }
  }

  /** Runs the first command in `input`. Returns its length, or 0 if it isn't complete yet. */
  #execute(input: readonly number[]): number {
    const [first, second, third] = input
    switch (first) {
      case 0x00:
        return 1
      case 0x0c:
        this.#endPage(false)
        return 1
      case 0x1a:
        this.#endPage(true)
        return 1
      case 0x5a:
        if (!this.#settings.compressed) this.violations.push('Z needs TIFF compression')
        this.#addLine(new Uint8Array(LINE_BYTES))
        return 1
      case 0x4d:
        if (second === undefined) return 0
        if (second !== 0 && second !== 2) this.violations.push(`M ${second} is reserved`)
        this.#settings.compressed = second === 2
        return 2
      case 0x47: {
        if (third === undefined) return 0
        const length = second! + third * 256
        if (input.length < 3 + length) return 0
        this.#readLine(Uint8Array.from(input.slice(3, 3 + length)))
        return 3 + length
      }
      case 0x1b:
        if (second === undefined) return 0
        if (second === 0x40) {
          this.#reset()
          return 2
        }
        if (second === 0x69) return this.#executeExtended(input)
        break
    }
    this.violations.push(`Unknown byte 0x${first!.toString(16).padStart(2, '0')}`)
    return 1
  }

  #executeExtended(input: readonly number[]): number {
    const code = input[2]
    if (code === undefined) return 0
    const size = EXTENDED_SIZES.get(code)
    if (size === undefined) {
      this.violations.push(`Unknown command ESC i 0x${code.toString(16).padStart(2, '0')}`)
      return 3
    }
    if (input.length < size) return 0
    const value = input[3]!
    const settings = this.#settings
    switch (code) {
      case 0x53: // S: status request
        this.#send(0x00)
        break
      case 0x61: // a: command mode
        if (value !== 1) this.violations.push(`Command mode ${value} doesn't exist on this printer`)
        this.#rasterMode = value === 1
        break
      case 0x21: // !: status notification
        settings.notify = value === 0
        break
      case 0x4d: // M: various modes
        settings.mode = value
        settings.autoCut = (value & 0x40) !== 0
        break
      case 0x4b: // K: advanced modes
        settings.chain = (value & 0x08) === 0
        settings.highResolution = (value & 0x40) !== 0
        break
      case 0x64: // d: margin
        settings.margin = value + input[4]! * 256
        break
      case 0x41: // A: cut each N labels
        this.violations.push('ESC i A is not supported by the PT-P710BT')
        break
      case 0x7a: // z: print information
        this.#readPrintInformation(input.slice(3, 13))
        break
    }
    return size
  }

  #readPrintInformation(n: readonly number[]): void {
    this.#expectedLines = n[4]! + n[5]! * 0x100 + n[6]! * 0x10000 + n[7]! * 0x1000000
    const wrongPage = (n[8] === 0) !== (this.#pageInJob === 0)
    if (wrongPage) this.violations.push(`n9 is ${n[8]} on page ${this.#pageInJob + 1}`)
    const checksWidth = (n[0]! & 0x04) !== 0
    if (checksWidth && this.#tape && n[2] !== this.#tape.code) this.break('wrong-tape')
  }

  #reset(): void {
    this.#settings = { ...DEFAULTS }
    this.#lines = []
    this.#expectedLines = undefined
    this.#pageInJob = 0
  }

  #readLine(data: Uint8Array): void {
    let line = data
    if (this.#settings.compressed) {
      if (data.length > LINE_BYTES + 1) this.violations.push(`G has ${data.length} bytes`)
      try {
        line = unpackBits(data)
      } catch {
        this.violations.push('G has broken PackBits data')
        line = new Uint8Array(LINE_BYTES)
      }
    }
    if (line.length !== LINE_BYTES) this.violations.push(`A raster line has ${line.length} bytes`)
    // "The remainder is filled with 0 data", and "the excess is cut off".
    const buffer = new Uint8Array(LINE_BYTES)
    buffer.set(line.subarray(0, LINE_BYTES))
    this.#addLine(buffer)
  }

  #addLine(line: Uint8Array): void {
    if (!this.#rasterMode) this.violations.push('Raster data came before raster mode was on')
    this.#lines.push(line)
  }

  #endPage(last: boolean): void {
    const lines = this.#lines
    this.#lines = []
    if (this.#expectedLines !== lines.length) {
      this.violations.push(`Expected ${this.#expectedLines} raster lines but got ${lines.length}`)
    }
    const index = this.#pageInJob
    this.#pageInJob = last ? 0 : index + 1
    if (this.#fault || !this.#tape) {
      this.#send(0x02)
      return
    }
    const failure = this.#options.failPage?.(index)
    if (failure?.afterStart === false) {
      this.break(failure.fault)
      return
    }
    if (this.#printing) this.violations.push('A page was sent while the printer was printing')
    // The settings may change before a slow page is done, so keep the ones it was sent with.
    const settings = { ...this.#settings }
    const page = { lines, first: index === 0, last, tape: this.#tape, settings }
    const printing = this.#print(page, failure, this.#printing)
    this.#printing = printing
    void printing.then(() => {
      if (this.#printing === printing) this.#printing = undefined
    })
  }

  async #print(
    page: Page,
    failure: PageFailure | undefined,
    previous: Promise<void> | undefined,
  ): Promise<void> {
    if (previous) await previous
    if (this.#fault) return // the page before this one failed
    const { lines, settings } = page
    if (settings.notify) this.#send(0x06, 0x01)
    const { msPerLine = 0 } = this.#options
    if (msPerLine > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, msPerLine * lines.length))
    } else {
      await Promise.resolve()
    }
    if (failure) {
      this.break(failure.fault)
      return
    }
    this.#moveTape(page)
    this.pagesPrinted++
    if (!settings.notify) return
    this.#send(0x01, 0x01)
    this.#send(0x06, 0x00)
  }

  /** Works out where the tape is cut. */
  #moveTape({ lines, first, last, tape, settings }: Page): void {
    const { autoCut, chain, highResolution } = settings
    const { cutsEarlyBy = 0 } = this.#options
    const isLastCut = last && !chain
    if (this.#blankAhead) {
      // The last cut left blank tape between the head and the cutter. It comes out first.
      this.#feed(blankTape(HEAD_TO_CUTTER_DOTS - this.#fedAhead), tape)
      this.#fedAhead = 0
      this.#blankAhead = false
    }
    const alone = autoCut || this.#strip.length === 0
    if (autoCut) this.#cut(tape, cutsEarlyBy)
    if (lines.length > 0) {
      const dotLength = highResolution ? 0.5 : 1
      const margin = settings.margin * dotLength
      const gap = first ? 0 : LABEL_GAP_DOTS
      const printed = gap + lines.length * dotLength + 2 * margin
      const willBeCut = autoCut || isLastCut
      const padding = willBeCut && alone ? Math.max(0, HEAD_TO_CUTTER_DOTS - printed) : 0
      const label = bitmapFromRasterLines(lines, tape)
      const length = printed + padding
      this.#feed({ label, highResolution, gap, margin, padding, length }, tape)
    }
    if (isLastCut) {
      if (cutsEarlyBy < 0) {
        this.#fedAhead = -cutsEarlyBy
        this.#feed(blankTape(this.#fedAhead), tape)
      }
      this.#cut(tape, Math.max(0, cutsEarlyBy))
      this.#blankAhead = true
    }
  }

  /** Moves tape past the print head, and does a late cut when it is due. */
  #feed(segment: TapeSegment, tape: Tape): void {
    this.#strip.push(segment)
    if (this.#lateCut === undefined) return
    const beyond = segment.length - segment.gap - this.#lateCut
    this.#lateCut = undefined
    this.#cut(tape, beyond)
  }

  /** Cuts the tape this many dots before the part that is at the print head. */
  #cut(tape: Tape, before: number): void {
    if (before < 0) {
      this.#lateCut = -before
      return
    }
    const [segments, rest] = splitTape(this.#strip, lengthOf(this.#strip) - before)
    if (segments.length === 0) return
    this.#strip = rest
    const piece: TapePiece = { tape, segments, length: lengthOf(segments) }
    this.pieces.push(piece)
    this.#options.onPiece?.(piece)
  }

  #send(type: number, phase = 0): void {
    const status = new Uint8Array(32)
    status.set([0x80, 0x20, 0x42, 0x30, 0x76, 0x30])
    if (this.#tape) {
      status[10] = this.#tape.code
      status[11] = 0x01 // laminated
      status[24] = 0x01 // white tape
      status[25] = 0x08 // black text
    }
    status[15] = this.#settings.mode
    status[18] = type
    status[19] = phase
    const fault = this.#fault ?? (this.#tape ? undefined : 'no-tape')
    const [offset, bit] = (fault && FAULT_BITS[fault]) ?? []
    if (offset !== undefined && bit !== undefined) status[offset]! |= bit
    this.#outbox.push(status)
  }
}

const blankTape = (length: number): TapeSegment => ({
  label: null,
  highResolution: false,
  gap: 0,
  margin: 0,
  padding: 0,
  length,
})

const lengthOf = (segments: readonly TapeSegment[]): number =>
  segments.reduce((sum, segment) => sum + segment.length, 0)

/** Splits tape `at` dots from its start. */
function splitTape(
  segments: readonly TapeSegment[],
  at: number,
): [before: TapeSegment[], after: TapeSegment[]] {
  const before: TapeSegment[] = []
  const after: TapeSegment[] = []
  let start = 0
  for (const segment of segments) {
    const split = Math.min(Math.max(at - start, 0), segment.length)
    if (split === segment.length) before.push(segment)
    else if (split === 0) after.push(segment)
    else {
      before.push(cropSegment(segment, 0, split))
      after.push(cropSegment(segment, split, segment.length))
    }
    start += segment.length
  }
  return [before, after]
}

/** A part of a segment. Its blank dots become a part of the label. */
function cropSegment(segment: TapeSegment, from: number, to: number): TapeSegment {
  const { label, highResolution, gap, margin } = segment
  if (!label) return blankTape(to - from)
  const columns = highResolution ? 2 : 1
  const width = (to - from) * columns
  const skipped = (from - gap - margin) * columns
  const data = new Uint8Array(width * label.height)
  for (let i = 0; i < data.length; i++) {
    const x = (i % width) + skipped
    if (x >= 0 && x < label.width) data[i] = label.data[Math.floor(i / width) * label.width + x]!
  }
  if (!data.includes(1)) return blankTape(to - from)
  const cropped = { width, height: label.height, data }
  return { label: cropped, highResolution, gap: 0, margin: 0, padding: 0, length: to - from }
}

/** Whole lengths of the `ESC i` commands, by their third byte. */
const EXTENDED_SIZES = new Map([
  [0x53, 3],
  [0x61, 4],
  [0x21, 4],
  [0x4d, 4],
  [0x4b, 4],
  [0x41, 4],
  [0x64, 5],
  [0x7a, 13],
  [0x55, 18], // "Job ID setting", which Brother's driver sends and its manual calls internal
])

/** Messages from the printer that the host hasn't read yet. */
class Outbox implements AsyncIterable<Uint8Array> {
  ended = false
  #error: Error | undefined
  #messages: Uint8Array[] = []
  #wake: (() => void) | undefined

  push(message: Uint8Array): void {
    if (this.ended) return
    this.#messages.push(message)
    this.#wake?.()
  }

  end(error?: Error): void {
    this.ended = true
    this.#error = error
    this.#wake?.()
  }

  reopen(): void {
    this.ended = false
    this.#error = undefined
    this.#messages = []
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    while (true) {
      const message = this.#messages.shift()
      if (message) {
        yield message
        continue
      }
      if (this.#error) throw this.#error
      if (this.ended) return
      await new Promise<void>((resolve) => (this.#wake = resolve))
    }
  }
}
