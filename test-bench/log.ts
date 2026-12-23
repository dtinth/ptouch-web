import type { PrinterStatus } from '../src/index.ts'

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ')

/** A time-stamped list of everything that happened, for the report. */
export class Log {
  readonly lines: string[] = []
  readonly #start = performance.now()
  readonly #onLine: (line: string) => void

  constructor(onLine: (line: string) => void) {
    this.#onLine = onLine
  }

  add(text: string): void {
    const seconds = ((performance.now() - this.#start) / 1000).toFixed(2)
    const line = `[${seconds}] ${text}`
    this.lines.push(line)
    this.#onLine(line)
  }

  data(direction: 'in' | 'out', bytes: Uint8Array): void {
    const shown = direction === 'in' || bytes.length <= 40 ? `: ${hex(bytes)}` : ''
    this.add(`${direction === 'in' ? '←' : '→'} ${bytes.length} bytes${shown}`)
  }

  status(status: PrinterStatus): void {
    const faults = status.faults.length > 0 ? `, faults: ${status.faults.join(', ')}` : ''
    this.add(`  ${status.type}, ${status.phase}${faults}`)
  }
}

export function statusSummary(status: PrinterStatus): [name: string, value: string][] {
  const { media } = status
  return [
    ['Model', status.model ?? 'unknown'],
    ['Tape', media ? `${media.tape?.widthMm ?? media.widthCode} mm, ${media.kind}` : 'none'],
    ['Colors', media ? `${media.textColor} on ${media.tapeColor}` : 'unknown'],
    ['Problems', status.faults.join(', ') || 'none'],
    ['Raw status', hex(status.raw)],
  ]
}
