/**
 * One function per printer command. Names in quotes are the ones in Brother's raster command
 * reference for the PT-E550W, PT-P750W and PT-P710BT (version 1.02).
 */
import { packBits } from './packbits.ts'
import { LINE_BYTES } from './tape.ts'

const ESC = 0x1b
const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)

/** "Invalidate": 100 empty bytes, which end any command that was cut off. */
export const invalidate = (): Uint8Array => new Uint8Array(100)

/** "Initialize": clears the print buffer and resets the settings below. */
export const initialize = (): Uint8Array => bytes(ESC, 0x40)

/** "Status information request": the printer answers with 32 bytes. Not allowed while it prints. */
export const requestStatus = (): Uint8Array => bytes(ESC, 0x69, 0x53)

/** "Switch dynamic command mode", to raster. */
export const rasterMode = (): Uint8Array => bytes(ESC, 0x69, 0x61, 0x01)

/** "Switch automatic status notification mode": lets the printer report progress by itself. */
export const statusNotifications = (on: boolean): Uint8Array => bytes(ESC, 0x69, 0x21, on ? 0 : 1)

export interface PrintInformation {
  /** The tape's {@link Tape.code}. The printer refuses the job if another width is loaded. */
  tapeCode: number
  /** Raster lines in this page. */
  lines: number
  /** Whether this is the first page of the job. */
  firstPage: boolean
}

/** "Print information command". */
export function printInformation({ tapeCode, lines, firstPage }: PrintInformation): Uint8Array {
  const recover = 0x80
  const checkWidth = 0x04
  return bytes(
    ESC,
    0x69,
    0x7a,
    recover | checkWidth,
    0,
    tapeCode,
    0,
    lines & 0xff,
    (lines >> 8) & 0xff,
    (lines >> 16) & 0xff,
    (lines >>> 24) & 0xff,
    firstPage ? 0 : 1,
    0,
  )
}

/** "Various mode settings": whether to cut after each page. */
export const autoCut = (on: boolean): Uint8Array => bytes(ESC, 0x69, 0x4d, on ? 0x40 : 0)

export interface AdvancedModes {
  /** With chain printing, the last label isn't fed out or cut. */
  chain: boolean
  /** Twice as many raster lines for the same length of tape. */
  highResolution: boolean
}

/** "Advanced mode settings". */
export const advancedModes = ({ chain, highResolution }: AdvancedModes): Uint8Array =>
  bytes(ESC, 0x69, 0x4b, (chain ? 0 : 0x08) | (highResolution ? 0x40 : 0))

/** "Specify margin amount": blank dots before and after each label. */
export const margin = (dots: number): Uint8Array =>
  bytes(ESC, 0x69, 0x64, dots & 0xff, (dots >> 8) & 0xff)

/** "Select compression mode": PackBits or none. */
export const compression = (on: boolean): Uint8Array => bytes(0x4d, on ? 2 : 0)

/** "Raster graphics transfer" of one line of {@link LINE_BYTES} bytes, without compression. */
export const rasterLine = (line: Uint8Array): Uint8Array => bytes(0x47, line.length, 0, ...line)

/**
 * One raster line in compressed form: "Zero raster graphics" for a blank line, or else a "Raster
 * graphics transfer" of PackBits data.
 */
export function compressedRasterLine(line: Uint8Array): Uint8Array {
  if (line.every((byte) => byte === 0)) return bytes(0x5a)
  const packed = packBits(line)
  // Brother's rule: when packing makes the line longer, send it as one plain run instead.
  const data = packed.length > LINE_BYTES ? bytes(line.length - 1, ...line) : packed
  return bytes(0x47, data.length, 0, ...data)
}

/** "Print command", for every page but the last. */
export const printPage = (): Uint8Array => bytes(0x0c)

/** "Print command with feeding", for the last page. */
export const printLastPage = (): Uint8Array => bytes(0x1a)
