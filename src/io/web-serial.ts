import type { PrinterConnection } from '../connection.ts'
import { PTouchError } from '../errors.ts'

export interface SerialOptions {
  /**
   * How often to try to open the port. The first try often fails when a Bluetooth printer has been
   * idle. Default: 2.
   */
  attempts?: number
}

export interface SerialRequestOptions extends SerialOptions {
  /** Passed to `navigator.serial.requestPort()`. The default lists every port. */
  request?: SerialPortRequestOptions
}

const NO_RESPONSE_HINT =
  "Check that the printer is on and that no phone or other program is using it. On a Mac, pick the printer's `cu.` port. If it still doesn't answer, remove the printer in the Bluetooth settings, pair it again, and don't add it as a printer."

/** Whether this browser has Web Serial. */
export function isSerialSupported(): boolean {
  return 'serial' in navigator
}

/**
 * Lets the person pick a serial port, and opens it. A printer that is paired over Bluetooth shows up
 * as a serial port. Call this from a click. If the person picks nothing, the browser's
 * `NotFoundError` comes through.
 */
export async function requestSerialConnection(
  options: SerialRequestOptions = {},
): Promise<PrinterConnection> {
  return openSerialConnection(await navigator.serial.requestPort(options.request), options)
}

/** Opens a port that you already have, for example from `navigator.serial.getPorts()`. */
export async function openSerialConnection(
  port: SerialPort,
  { attempts = 2 }: SerialOptions = {},
): Promise<PrinterConnection> {
  for (let attempt = 1; ; attempt++) {
    try {
      // The API wants a speed. Bluetooth ignores it.
      await port.open({ baudRate: 9600 })
      return new SerialConnection(port)
    } catch (error) {
      const mayWorkNextTime = error instanceof DOMException && error.name === 'NetworkError'
      if (mayWorkNextTime && attempt < attempts) continue
      throw new PTouchError('open-failed', openFailedMessage(error), { cause: error })
    }
  }
}

function openFailedMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'InvalidStateError') {
    return 'This page already uses that port.'
  }
  return "The port couldn't be opened. Check that the printer is on and near, and that no other program uses it. On a Mac, pick the port whose name starts with `cu.`."
}

class SerialConnection implements PrinterConnection {
  readonly incoming: AsyncIterable<Uint8Array>
  readonly noResponseHint = NO_RESPONSE_HINT
  readonly #port: SerialPort
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>
  #reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  #writing = 0
  #closed: Promise<void> | undefined

  constructor(port: SerialPort) {
    this.#port = port
    this.#writer = port.writable!.getWriter()
    this.incoming = this.#read()
  }

  async write(data: Uint8Array): Promise<void> {
    this.#writing++
    try {
      await this.#writer.write(data)
    } finally {
      this.#writing--
    }
  }

  close(): Promise<void> {
    this.#closed ??= this.#close()
    return this.#closed
  }

  async #close(): Promise<void> {
    await this.#reader?.cancel().catch(() => {})
    this.#reader?.releaseLock()
    // A write to a printer that is gone may never settle, so throw it away instead of waiting.
    if (this.#writing > 0) void this.#writer.abort().catch(() => {})
    this.#writer.releaseLock()
    await this.#port.close().catch((error: unknown) => {
      // The port is already closed when the device has gone away.
      if (!(error instanceof DOMException)) throw error
    })
  }

  async *#read(): AsyncGenerator<Uint8Array> {
    // `readable` is replaced after an error that the port survives, such as a framing error. It
    // becomes null after one that it doesn't.
    while (this.#port.readable && !this.#closed) {
      this.#reader = this.#port.readable.getReader()
      try {
        while (true) {
          const { value, done } = await this.#reader.read()
          if (done) break
          if (value.length > 0) yield value
        }
      } catch (error) {
        if (this.#closed) return
        if (!this.#port.readable) {
          throw new PTouchError('disconnected', 'The printer disconnected.', { cause: error })
        }
      } finally {
        this.#reader.releaseLock()
      }
    }
  }
}
