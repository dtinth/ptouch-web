import { TAPES, type Tape } from './tape.ts'

/** Bytes in one status message. */
export const STATUS_BYTES = 32

/** Something that stops the printer from printing. */
export type PrinterFault =
  | 'no-tape'
  | 'wrong-tape'
  | 'incompatible-tape'
  | 'cutter-jam'
  | 'low-battery'
  | 'high-voltage-adapter'
  | 'cover-open'
  | 'overheating'
  | 'unknown'

export type StatusType =
  | 'reply'
  | 'printing-completed'
  | 'error'
  | 'turned-off'
  | 'notification'
  | 'phase-change'
  | 'unknown'

export interface Media {
  /** The tape's size, or `undefined` if this library doesn't know it. */
  readonly tape: Tape | undefined
  /** The width that the printer reports, in whole millimetres. */
  readonly widthCode: number
  readonly kind: 'laminated' | 'non-laminated' | 'heat-shrink' | 'incompatible' | 'unknown'
  /** The colour of the tape, for example `'white'`. */
  readonly tapeColor: string
  /** The colour that prints, for example `'black'`. */
  readonly textColor: string
}

export interface PrinterStatus {
  /** Why the printer sent this message. */
  readonly type: StatusType
  /** Whether the printer can receive a page or is printing one. */
  readonly phase: 'receiving' | 'printing' | 'unknown'
  /** What a `'notification'` is about. */
  readonly notification: 'none' | 'cover-open' | 'cover-closed' | 'unknown'
  /** Everything that is wrong, or an empty list. */
  readonly faults: readonly PrinterFault[]
  /** For example `'PT-P710BT'`, or `undefined` if this library doesn't know the model. */
  readonly model: string | undefined
  /** The loaded tape, or `null` if there is none. */
  readonly media: Media | null
  /** The 32 bytes as they came. */
  readonly raw: Uint8Array
}

const MODELS = new Map([
  [0x66, 'PT-E550W'],
  [0x68, 'PT-P750W'],
  [0x76, 'PT-P710BT'], // not in Brother's reference; read from a real printer
])

const TYPES = new Map<number, StatusType>([
  [0x00, 'reply'],
  [0x01, 'printing-completed'],
  [0x02, 'error'],
  [0x04, 'turned-off'],
  [0x05, 'notification'],
  [0x06, 'phase-change'],
])

const KINDS = new Map<number, Media['kind']>([
  [0x01, 'laminated'],
  [0x03, 'non-laminated'],
  [0x11, 'heat-shrink'],
  [0x17, 'heat-shrink'],
  [0xff, 'incompatible'],
])

const COLORS = new Map([
  [0x01, 'white'],
  [0x02, 'other'],
  [0x03, 'clear'],
  [0x04, 'red'],
  [0x05, 'blue'],
  [0x06, 'yellow'],
  [0x07, 'green'],
  [0x08, 'black'],
  [0x09, 'clear'], // clear tape that prints white
  [0x0a, 'gold'],
  [0x20, 'matte white'],
  [0x21, 'matte clear'],
  [0x22, 'matte silver'],
  [0x23, 'satin gold'],
  [0x24, 'satin silver'],
  [0x30, 'blue (D)'],
  [0x31, 'red (D)'],
  [0x40, 'fluorescent orange'],
  [0x41, 'fluorescent yellow'],
  [0x50, 'berry pink'],
  [0x51, 'light gray'],
  [0x52, 'lime green'],
  [0x60, 'yellow (fabric)'],
  [0x61, 'pink (fabric)'],
  [0x62, 'blue (fabric)'],
  [0x70, 'white (heat-shrink tube)'],
  [0x90, 'white (flexible ID)'],
  [0x91, 'yellow (flexible ID)'],
  [0xf0, 'cleaning'],
  [0xf1, 'stencil'],
  [0xff, 'incompatible'],
])

/** Reads one 32-byte status message. Throws a `RangeError` if the bytes aren't one. */
export function parseStatus(raw: Uint8Array): PrinterStatus {
  if (raw.length !== STATUS_BYTES || !hasHeader(raw, 0)) {
    throw new RangeError('Not a status message')
  }
  const type = TYPES.get(raw[18]!) ?? 'unknown'
  const phaseType = raw[19]!
  const phaseNumber = (raw[20]! << 8) | raw[21]!
  return {
    type,
    phase: phaseType === 0 ? 'receiving' : phaseType === 1 ? 'printing' : 'unknown',
    notification: (['none', 'cover-open', 'cover-closed'] as const)[raw[22]!] ?? 'unknown',
    faults: readFaults(raw, type, phaseType === 1 && phaseNumber === 0x14),
    model: MODELS.get(raw[4]!),
    media: readMedia(raw),
    raw: raw.slice(),
  }
}

function readFaults(raw: Uint8Array, type: StatusType, coverOpenWhilePrinting: boolean) {
  const faults: PrinterFault[] = []
  const [error1, error2] = [raw[8]!, raw[9]!]
  if (error1 & 0x01) faults.push('no-tape')
  if (error1 & 0x04) faults.push('cutter-jam')
  if (error1 & 0x08) faults.push('low-battery')
  if (error1 & 0x40) faults.push('high-voltage-adapter')
  if (error2 & 0x01) faults.push('wrong-tape')
  if (error2 & 0x10 || coverOpenWhilePrinting) faults.push('cover-open')
  if (error2 & 0x20) faults.push('overheating')
  if (raw[11] === 0xff) faults.push('incompatible-tape')
  if (type === 'error' && faults.length === 0) faults.push('unknown')
  return faults
}

function readMedia(raw: Uint8Array): Media | null {
  const widthCode = raw[10]!
  if (widthCode === 0) return null
  const kind = KINDS.get(raw[11]!) ?? 'unknown'
  // Only these are known to have other print areas. A compatible cassette may report any other kind.
  const isTze = kind !== 'heat-shrink' && kind !== 'incompatible'
  return {
    tape: isTze ? TAPES.find((tape) => tape.code === widthCode) : undefined,
    widthCode,
    kind,
    tapeColor: colorName(raw[24]!),
    textColor: colorName(raw[25]!),
  }
}

function colorName(id: number): string {
  return COLORS.get(id) ?? `unknown (0x${id.toString(16).padStart(2, '0')})`
}

const HEADER = [0x80, STATUS_BYTES, 0x42]

function hasHeader(bytes: ArrayLike<number>, at: number): boolean {
  return HEADER.every((byte, i) => at + i >= bytes.length || bytes[at + i] === byte)
}

/**
 * Rebuilds status messages from a stream. Bluetooth keeps no message boundaries: one read can hold
 * half a message, or two of them.
 */
export class StatusReader {
  #pending: number[] = []

  /** Takes the next bytes from the printer and returns every message that they complete. */
  push(chunk: Uint8Array): PrinterStatus[] {
    this.#pending.push(...chunk)
    const messages: PrinterStatus[] = []
    while (this.#pending.length > 0) {
      const start = this.#pending.findIndex((_, i) => hasHeader(this.#pending, i))
      this.#pending.splice(0, start < 0 ? this.#pending.length : start)
      if (this.#pending.length < STATUS_BYTES) break
      messages.push(parseStatus(Uint8Array.from(this.#pending.splice(0, STATUS_BYTES))))
    }
    return messages
  }
}
