import type { PrinterFault, PrinterStatus } from './protocol/status.ts'

export type PTouchErrorCode =
  | PrinterFault
  /** The connection couldn't be opened. */
  | 'open-failed'
  /** The connection is open, but the printer doesn't answer or doesn't take data. */
  | 'no-response'
  /** The connection was lost, or it was closed while something was still running. */
  | 'disconnected'
  /** The printer is already doing something for this program. */
  | 'busy'
  /** The printer reports a tape whose print area this library doesn't know. */
  | 'unsupported-tape'
  | 'turned-off'

export interface PTouchErrorOptions {
  cause?: unknown
  status?: PrinterStatus | undefined
  resumeFrom?: number | undefined
}

/** Every failure that this library reports, apart from wrong arguments (`RangeError`). */
export class PTouchError extends Error {
  override readonly name = 'PTouchError'
  readonly code: PTouchErrorCode
  /** The status message that reported the problem, if one did. */
  readonly status: PrinterStatus | undefined
  /**
   * When a print job fails: the position of the label to start again from. Brother's rule is to
   * resend from the last label that the printer began to print, since "printing completed" can
   * arrive before a label is really done.
   */
  readonly resumeFrom: number | undefined

  constructor(code: PTouchErrorCode, message: string, options: PTouchErrorOptions = {}) {
    super(message, { cause: options.cause })
    this.code = code
    this.status = options.status
    this.resumeFrom = options.resumeFrom
  }
}

const FAULT_MESSAGES: Record<PrinterFault, string> = {
  'no-tape': 'No tape, or the cover is open.',
  'wrong-tape':
    "The loaded tape isn't the width that this job was made for. If the message stays after you change the tape, press the printer's power button once.",
  'incompatible-tape': "The printer can't use this tape.",
  'cutter-jam': 'The cutter is jammed.',
  'low-battery': 'The battery is too low.',
  'high-voltage-adapter': 'The power adapter has the wrong voltage.',
  'cover-open': 'The cover is open.',
  overheating: 'The printer is too hot. Let it cool down.',
  unknown: "The printer reported an error that it didn't explain.",
}

export function faultError(
  faults: readonly PrinterFault[],
  options: PTouchErrorOptions = {},
): PTouchError {
  const message = faults.map((fault) => FAULT_MESSAGES[fault]).join(' ')
  return new PTouchError(faults[0] ?? 'unknown', message || FAULT_MESSAGES.unknown, options)
}
