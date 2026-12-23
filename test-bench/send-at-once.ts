import type { PrinterConnection, PrinterStatus } from '../src/index.ts'
import { PTouchError } from '../src/index.ts'
import { faultError } from '../src/errors.ts'

/** How long the printer must stay ready before the job counts as done. */
const QUIET = 3_000
/** How long the printer may say nothing at all. */
const SILENCE = 60_000

/**
 * Sends a whole job without waiting for the printer between its labels. Brother asks senders to wait,
 * so the library doesn't offer this. It exists to find out what the waiting does to a real print.
 */
export class AtOnceSender {
  readonly #connection: PrinterConnection
  readonly #quiet: number
  #onStatus: ((status: PrinterStatus) => void) | undefined

  constructor(connection: PrinterConnection, quiet = QUIET) {
    this.#connection = connection
    this.#quiet = quiet
  }

  /** Pass every status message here. */
  readonly onStatus = (status: PrinterStatus): void => this.#onStatus?.(status)

  /** Settles when the printer has been ready for a while, since its messages may come merged. */
  async send(data: Uint8Array): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        let written = false
        let ready = false
        const wait = () => {
          clearTimeout(timer)
          const done = written && ready
          timer = setTimeout(
            () => (done ? resolve() : reject(new PTouchError('no-response', STUCK))),
            done ? this.#quiet : SILENCE,
          )
        }
        this.#onStatus = (status) => {
          const faults = status.faults.filter((fault) => fault !== 'low-battery')
          if (status.type === 'error' || faults.length > 0) reject(faultError(faults, { status }))
          ready = status.type === 'phase-change' && status.phase === 'receiving'
          wait()
        }
        wait()
        this.#connection.write(data).then(() => {
          written = true
          wait()
        }, reject)
      })
    } finally {
      clearTimeout(timer)
      this.#onStatus = undefined
    }
  }
}

const STUCK =
  'The printer stopped answering. Press Disconnect, turn the printer off and on, and connect again.'
