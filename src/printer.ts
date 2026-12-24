import type { PrinterConnection } from './connection.ts'
import { faultError, PTouchError } from './errors.ts'
import type { Bitmap } from './protocol/bitmap.ts'
import { requestStatus } from './protocol/commands.ts'
import {
  checkLabel,
  encodeFeedAndCut,
  encodePages,
  encodeReset,
  type LabelOptions,
  LIMITS,
} from './protocol/job.ts'
import { type PrinterFault, type PrinterStatus, StatusReader } from './protocol/status.ts'
import type { Tape } from './protocol/tape.ts'

export interface PrinterOptions {
  /** How long to wait for an answer to a status request, in milliseconds. Default: 5000. */
  replyTimeout?: number
  /** How often to ask for the first status before giving up. Default: 3. */
  attempts?: number
  /** Called with every status message, including the ones that arrive while printing. */
  onStatus?: (status: PrinterStatus) => void
  /** Called with every block of bytes sent (`'out'`) or received (`'in'`). */
  onData?: (direction: 'in' | 'out', data: Uint8Array) => void
  /** Called once if the connection is lost. Not called after {@link PTouchPrinter.close}. */
  onDisconnect?: (error: PTouchError) => void
}

export interface PrintProgress {
  /** Position of the label, from 0. */
  index: number
  /** Labels in the job. */
  total: number
  state: 'sending' | 'printing' | 'done'
}

export interface PrintOptions extends LabelOptions {
  /**
   * Stops the job before its next label. The label that is printing still finishes, and it may stay
   * inside the printer: {@link PTouchPrinter.feedAndCut} pushes it out.
   */
  signal?: AbortSignal
  onProgress?: (progress: PrintProgress) => void
}

/** Silence that is still normal while a label prints: a long label can take over a minute. */
const printTimeout = (columns: number): number => 30_000 + columns * 20

/**
 * How much to hand to the connection at a time. What it has can't be taken back, so this is what a
 * printer still gets after an error.
 */
const PART_SIZE = 4096

/** How long to wait for the last message about a label after "printing completed". */
const SETTLE_TIMEOUT = 2_000

/** A P-touch printer on an open connection. */
export class PTouchPrinter {
  readonly #connection: PrinterConnection
  readonly #options: PrinterOptions
  readonly #reader = new StatusReader()
  /** Messages that nobody has read yet. */
  #inbox: PrinterStatus[] = []
  /** Wakes whoever waits for a message or for the end of the connection. */
  #wake: (() => void) | undefined
  /** Set once the connection has ended, for any reason. */
  #ended: PTouchError | undefined
  #receivedBytes = 0
  #closing = false
  #busy = false
  #status!: PrinterStatus

  private constructor(connection: PrinterConnection, options: PrinterOptions) {
    this.#connection = connection
    this.#options = options
  }

  /**
   * Takes over a connection and asks the printer for its status. If the printer doesn't answer, this
   * closes the connection and throws a {@link PTouchError} with the code `'no-response'`.
   */
  static async open(
    connection: PrinterConnection,
    options: PrinterOptions = {},
  ): Promise<PTouchPrinter> {
    const printer = new PTouchPrinter(connection, options)
    void printer.#receive()
    try {
      await printer.#exclusive(() => printer.#readStatus(options.attempts ?? 3))
    } catch (error) {
      await printer.close().catch(() => {})
      throw error
    }
    return printer
  }

  /** The newest status message from the printer. */
  get status(): PrinterStatus {
    return this.#status
  }

  /** The loaded tape. Throws a {@link PTouchError} if there is none or if its size is unknown. */
  get tape(): Tape {
    return usableTape(this.#status)
  }

  /** Whether the connection has ended. */
  get closed(): boolean {
    return this.#ended !== undefined
  }

  /** Asks the printer for its status, for example after the tape was changed. */
  refreshStatus(): Promise<PrinterStatus> {
    return this.#exclusive(() => this.#readStatus(1))
  }

  /**
   * Prints one label or a batch. A batch is one job, so only its start wastes tape.
   *
   * Every label must be as tall as the tape's print area: see {@link Tape.printableDots}. The promise
   * settles when the printer reports that the last label is printed.
   */
  print(labels: Bitmap | readonly Bitmap[], options: PrintOptions = {}): Promise<void> {
    const job = 'data' in labels ? [labels] : labels
    return this.#exclusive(() => this.#print(job, options))
  }

  /**
   * Feeds the tape past the cutter and cuts it. This pushes out a label that chain printing left
   * inside.
   */
  feedAndCut(): Promise<void> {
    return this.#exclusive(async () => {
      const tape = await this.#prepare()
      await this.#send(encodeFeedAndCut(tape), printTimeout(0))
      await this.#waitForPage(printTimeout(0))
    })
  }

  /** Closes the connection. A job that is still running fails with the code `'disconnected'`. */
  async close(): Promise<void> {
    this.#closing = true
    this.#end(new PTouchError('disconnected', 'The connection was closed.'))
    await this.#connection.close()
  }

  async #print(labels: readonly Bitmap[], options: PrintOptions): Promise<void> {
    const { signal, onProgress } = options
    const total = labels.length
    signal?.throwIfAborted()
    if (total === 0) return
    const tape = await this.#prepare()
    // Check the whole batch first, so that a bad label can't stop a job halfway.
    for (const label of labels) checkLabel(label, tape, options)

    // A negative cut offset that is longer than the margin leaves the end of a label to the next page.
    const { cut = 'each', highResolution = false, cutOffset = 0 } = options
    const { margin = LIMITS[highResolution ? 'high' : 'normal'].defaultMargin } = options
    const endsLate = cut === 'each' && -cutOffset * (highResolution ? 2 : 1) > margin

    const pages = encodePages(labels, { ...options, tape })
    let resumeFrom = 0
    for (const [index, label] of labels.entries()) {
      if (signal?.aborted) {
        await this.#send(encodeReset(), printTimeout(0))
        signal.throwIfAborted()
      }
      const timeout = printTimeout(label.width)
      onProgress?.({ index, total, state: 'sending' })
      try {
        await this.#send(pages.next().value!, timeout)
        await this.#waitForPage(timeout, () => {
          resumeFrom = endsLate ? Math.max(0, index - 1) : index
          onProgress?.({ index, total, state: 'printing' })
        })
      } catch (error) {
        if (!(error instanceof PTouchError)) throw error
        const { cause, status } = error
        throw new PTouchError(error.code, error.message, { cause, status, resumeFrom })
      }
      onProgress?.({ index, total, state: 'done' })
    }
  }

  /** Resets the printer and checks that it is ready. Returns the loaded tape. */
  async #prepare(): Promise<Tape> {
    const status = await this.#readStatus(1)
    // The printer decides whether a low battery is too low: then it fails the job itself.
    const faults = status.faults.filter((fault) => fault !== 'low-battery')
    if (faults.length > 0) throw faultError(faults, { status })
    return usableTape(status)
  }

  async #readStatus(attempts: number): Promise<PrinterStatus> {
    const timeout = this.#options.replyTimeout ?? 5_000
    for (let attempt = 0; attempt < attempts; attempt++) {
      this.#inbox = []
      await this.#write(encodeReset(), timeout)
      await this.#write(requestStatus(), timeout)
      const deadline = Date.now() + timeout
      while (true) {
        const status = await this.#next(deadline - Date.now())
        if (!status) break
        if (status.type === 'reply') return status
      }
    }
    const message =
      this.#receivedBytes > 0
        ? "Something answered, but not with a P-touch printer's status."
        : "The connection opened, but the printer didn't answer."
    throw this.#noResponse(message)
  }

  /** Sends one page. Stops early if the printer reports a problem before it has taken everything. */
  async #send(data: Uint8Array, timeout: number): Promise<void> {
    let finished = false
    const progress = { stopped: false }
    const writing = this.#write(data, timeout, progress).finally(() => {
      finished = true
      this.#wake?.()
    })
    writing.catch(() => {}) // reported below, unless something else is reported first
    try {
      while (!finished) {
        const failed = this.#inbox.find((status) => failureOf(status))
        if (failed) throw failureOf(failed)
        if (this.#ended) throw this.#ended
        await this.#sleep(timeout)
      }
      await writing
    } finally {
      // The rest of a failed label must not end up in the next job.
      progress.stopped = true
    }
  }

  /** Waits until the printer has printed a page and can take the next one. */
  async #waitForPage(timeout: number, onPrinting?: () => void): Promise<void> {
    let printing = false
    let completed = false
    while (true) {
      const status = await this.#next(completed ? SETTLE_TIMEOUT : timeout)
      if (!status) {
        if (completed) return
        throw new PTouchError(
          'no-response',
          "The printer took the label but didn't report that it was printed.",
        )
      }
      const failure = failureOf(status)
      if (failure) throw failure
      if (status.type === 'printing-completed') completed = true
      if (status.type !== 'phase-change') continue
      if (status.phase === 'printing') {
        if (!printing) onPrinting?.()
        printing = true
      } else if (status.phase === 'receiving' && (printing || completed)) {
        return
      }
    }
  }

  /** Sends data in parts, until `progress` says to stop. `timeout` is for each part. */
  async #write(
    data: Uint8Array,
    timeout: number,
    progress: { readonly stopped: boolean } = { stopped: false },
  ): Promise<void> {
    for (let offset = 0; offset < data.length && !progress.stopped; offset += PART_SIZE) {
      await this.#writePart(data.subarray(offset, offset + PART_SIZE), timeout)
    }
  }

  async #writePart(data: Uint8Array, timeout: number): Promise<void> {
    if (this.#ended) throw this.#ended
    this.#options.onData?.('out', data)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(this.#noResponse('The printer stopped taking data.'))
      }, timeout)
    })
    try {
      await Promise.race([this.#connection.write(data), timedOut])
    } catch (error) {
      if (error instanceof PTouchError) throw error
      throw new PTouchError('disconnected', 'The data could not be sent to the printer.', {
        cause: error,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  #noResponse(message: string): PTouchError {
    const hint = this.#connection.noResponseHint
    return new PTouchError('no-response', hint ? `${message} ${hint}` : message)
  }

  /** The next message, or `undefined` if none comes in time. Throws if the connection ends. */
  async #next(timeout: number): Promise<PrinterStatus | undefined> {
    const deadline = Date.now() + timeout
    while (this.#inbox.length === 0) {
      if (this.#ended) throw this.#ended
      const left = deadline - Date.now()
      if (left <= 0) return undefined
      await this.#sleep(left)
    }
    return this.#inbox.shift()
  }

  /** Waits for anything to happen, but not longer than `timeout`. */
  #sleep(timeout: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.#wake = undefined
        resolve()
      }
      const timer = setTimeout(done, timeout)
      this.#wake = done
    })
  }

  async #receive(): Promise<void> {
    try {
      for await (const chunk of this.#connection.incoming) {
        this.#receivedBytes += chunk.length
        this.#options.onData?.('in', chunk)
        for (const status of this.#reader.push(chunk)) {
          this.#status = status
          this.#inbox.push(status)
          this.#options.onStatus?.(status)
        }
        this.#wake?.()
      }
      this.#end(new PTouchError('disconnected', 'The printer disconnected.'))
    } catch (error) {
      this.#end(
        error instanceof PTouchError
          ? error
          : new PTouchError('disconnected', 'The printer disconnected.', { cause: error }),
      )
    }
  }

  #end(error: PTouchError): void {
    if (this.#ended) return
    this.#ended = error
    this.#wake?.()
    if (!this.#closing) this.#options.onDisconnect?.(error)
  }

  async #exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.#ended) throw this.#ended
    if (this.#busy) throw new PTouchError('busy', 'The printer is still busy with another job.')
    this.#busy = true
    try {
      return await work()
    } finally {
      this.#busy = false
    }
  }
}

function usableTape(status: PrinterStatus): Tape {
  const { media } = status
  if (!media) throw faultError(['no-tape'], { status })
  if (!media.tape) {
    throw new PTouchError(
      'unsupported-tape',
      `This library doesn't know the print area of this tape (${media.kind}, ${media.widthCode} mm).`,
      { status },
    )
  }
  return media.tape
}

/** The error that a status message stands for, if it stands for one. */
function failureOf(status: PrinterStatus): PTouchError | undefined {
  const options = { status }
  if (status.type === 'turned-off') {
    return new PTouchError('turned-off', 'The printer was turned off.', options)
  }
  const isError = status.type === 'error'
  const faults: PrinterFault[] = status.faults.filter((f) => isError || f !== 'low-battery')
  if (status.type === 'notification' && status.notification === 'cover-open') {
    faults.push('cover-open')
  }
  return isError || faults.length > 0 ? faultError(faults, options) : undefined
}
