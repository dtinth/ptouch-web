/** Dots across the print head, which is also the width of every raster line. */
export const HEAD_DOTS = 128
/** Bytes in one uncompressed raster line. */
export const LINE_BYTES = HEAD_DOTS / 8
/** Tape between the print head and the cutter: 24.5 mm. Nothing shorter can be cut off. */
export const HEAD_TO_CUTTER_DOTS = 174
/** Dots per inch, both across and along the tape. */
export const DPI = 180
/** Dots per inch along the tape in high resolution. Across the tape it stays at {@link DPI}. */
export const HIGH_RESOLUTION_DPI = 360

/** A TZe tape size. */
export interface Tape {
  /** The width printed on the cassette, in millimetres. */
  readonly widthMm: number
  /** The width as the printer writes it: whole millimetres, so 3.5 mm is `4`. */
  readonly code: number
  /** Dots that can print across this tape. A label must be exactly this tall. */
  readonly printableDots: number
  /** Head dots above and below the printable ones. They must stay blank. */
  readonly sideMargin: number
  /** The whole width of the tape in dots, including the edges that can't print. */
  readonly widthDots: number
}

/** TZe tapes for the 128-dot head, from sections 2.3.2 and 2.3.5 of Brother's manual. */
export const TAPES: readonly Tape[] = [
  { widthMm: 3.5, code: 4, printableDots: 24, sideMargin: 52, widthDots: 24 },
  { widthMm: 6, code: 6, printableDots: 32, sideMargin: 48, widthDots: 42 },
  { widthMm: 9, code: 9, printableDots: 50, sideMargin: 39, widthDots: 64 },
  { widthMm: 12, code: 12, printableDots: 70, sideMargin: 29, widthDots: 84 },
  { widthMm: 18, code: 18, printableDots: 112, sideMargin: 8, widthDots: 128 },
  { widthMm: 24, code: 24, printableDots: 128, sideMargin: 0, widthDots: 170 },
]

/** Finds a TZe tape by its width, for example `tapeOfWidth(24)`. */
export function tapeOfWidth(widthMm: number): Tape {
  const tape = TAPES.find((t) => t.widthMm === widthMm)
  if (!tape) {
    const known = TAPES.map((t) => t.widthMm).join(', ')
    throw new RangeError(`No ${widthMm} mm tape. Known widths: ${known}`)
  }
  return tape
}

/** Converts a length along the tape to dots. */
export function mmToDots(mm: number, dpi = DPI): number {
  return Math.round((mm * dpi) / 25.4)
}

/** Converts dots along the tape to millimetres. */
export function dotsToMm(dots: number, dpi = DPI): number {
  return (dots * 25.4) / dpi
}
