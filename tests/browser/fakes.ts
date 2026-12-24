import type { VirtualPrinter } from '../../src/virtual/index.ts'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const networkError = (message: string) => new DOMException(message, 'NetworkError')

/** A `SerialPort` with a virtual printer behind it. It follows the Web Serial specification. */
export class FakeSerialPort {
  readable: ReadableStream<Uint8Array> | null = null
  writable: WritableStream<Uint8Array> | null = null
  opened = 0
  closed = 0
  /** Errors for the next calls of `open()`. */
  openErrors: Error[] = []
  /** Makes writes hang, as on a dead Bluetooth link. */
  stuck = false
  /** How long each write takes, in milliseconds. */
  writeDelay = 0
  readonly #printer: VirtualPrinter
  #incoming: ReadableStreamDefaultController<Uint8Array> | undefined

  constructor(printer: VirtualPrinter) {
    this.#printer = printer
  }

  asPort(): SerialPort {
    return this as unknown as SerialPort
  }

  async open(options: SerialOptions): Promise<void> {
    if (!options.baudRate) throw new TypeError('baudRate is required')
    if (this.readable) throw new DOMException('The port is already open.', 'InvalidStateError')
    const error = this.openErrors.shift()
    if (error) throw error
    this.opened++
    this.#openReadable()
    this.writable = new WritableStream({
      write: async (chunk) => {
        if (this.stuck) return new Promise(() => {})
        if (this.writeDelay > 0) await sleep(this.writeDelay)
        this.#printer.receive(chunk)
      },
    })
    const { incoming } = this.#printer.connect()
    void (async () => {
      try {
        for await (const chunk of incoming) this.#incoming?.enqueue(chunk)
      } catch {
        this.lose()
      }
    })()
  }

  async close(): Promise<void> {
    if (this.readable?.locked || this.writable?.locked) {
      throw new TypeError('Cannot close a port with locked streams')
    }
    if (!this.writable) throw new DOMException('The port is already closed.', 'InvalidStateError')
    this.readable = null
    this.writable = null
    this.closed++
  }

  /** An error that a port survives: the browser makes a new `readable`. */
  hiccup(): void {
    const old = this.#incoming
    this.#openReadable()
    old?.error(new DOMException('Framing error', 'FramingError'))
  }

  /** The device goes away. */
  lose(): void {
    this.readable = null
    this.#incoming?.error(networkError('The device has been lost.'))
  }

  #openReadable(): void {
    this.readable = new ReadableStream({
      start: (controller) => void (this.#incoming = controller),
    })
  }
}

/** A `USBDevice` with a virtual printer behind it. */
export class FakeUsbDevice {
  configuration: unknown = null
  opened = false
  claimed: number | undefined
  halted: string[] = []
  /** Sizes of the transfers to the printer. */
  transfers: number[] = []
  /** Results that come before the printer's own. */
  reads: { status: USBTransferStatus; data?: DataView }[] = []
  writeStatus: USBTransferStatus = 'ok'
  /** How long each transfer to the printer takes, in milliseconds. */
  writeDelay = 0
  /** Makes transfers to the printer hang, as when it takes no more data. */
  stuck = false
  /** Transfers to the printer that are under way at the same time. */
  underWay = 0
  mostUnderWay = 0
  /** The most that one transfer takes. */
  writeLimit = Infinity
  claimError: Error | undefined
  readonly #printer: VirtualPrinter
  readonly #interfaces: unknown
  #incoming: AsyncIterator<Uint8Array> | undefined
  #next: Promise<IteratorResult<Uint8Array>> | undefined
  #abort: ((error: Error) => void) | undefined
  #releaseWrite: (() => void) | undefined
  #abortWrite: ((error: Error) => void) | undefined

  constructor(printer: VirtualPrinter, interfaces: unknown = PRINTER_INTERFACES) {
    this.#printer = printer
    this.#interfaces = interfaces
  }

  asDevice(): USBDevice {
    return this as unknown as USBDevice
  }

  async open(): Promise<void> {
    this.opened = true
  }

  async selectConfiguration(value: number): Promise<void> {
    this.configuration = { configurationValue: value, interfaces: this.#interfaces }
  }

  async claimInterface(interfaceNumber: number): Promise<void> {
    if (this.claimError) throw this.claimError
    this.claimed = interfaceNumber
    this.#incoming = this.#printer.connect().incoming[Symbol.asyncIterator]()
  }

  async close(): Promise<void> {
    this.opened = false
    for (const abort of [this.#abort, this.#abortWrite]) {
      abort?.(new DOMException('The device was closed.', 'AbortError'))
    }
  }

  async transferIn(endpoint: number, length: number): Promise<unknown> {
    if (endpoint !== 1 || length !== PACKET_SIZE) throw new Error('Wrong read')
    const read = this.reads.shift()
    if (read) return read
    // Like the printer, answer with nothing when there is nothing to say.
    this.#next ??= this.#incoming!.next()
    const idle = new Promise<'idle'>((resolve) => setTimeout(resolve, 5, 'idle'))
    const closed = new Promise<never>((_, reject) => (this.#abort = reject))
    const result = await Promise.race([this.#next, idle, closed]).catch((error: unknown) => {
      if (error instanceof DOMException) throw error
      throw networkError('The device was disconnected.')
    })
    if (result === 'idle') return { status: 'ok', data: new DataView(new ArrayBuffer(0)) }
    this.#next = undefined
    // Chrome may hand out a view into a bigger buffer.
    const buffer = new Uint8Array(100).fill(0x80)
    buffer.set(result.value, 10)
    return { status: 'ok', data: new DataView(buffer.buffer, 10, result.value.length) }
  }

  async transferOut(endpoint: number, data: Uint8Array): Promise<unknown> {
    if (endpoint !== 2) throw new Error('Wrong write')
    this.mostUnderWay = Math.max(this.mostUnderWay, ++this.underWay)
    try {
      if (this.stuck) {
        await new Promise<void>((resolve, reject) => {
          this.#releaseWrite = resolve
          this.#abortWrite = reject
        })
      }
      if (this.writeDelay > 0) await sleep(this.writeDelay)
      if (!this.opened) throw new DOMException('The device was closed.', 'AbortError')
      if (this.writeStatus !== 'ok') return { status: this.writeStatus, bytesWritten: 0 }
      const taken = data.subarray(0, this.writeLimit)
      this.transfers.push(taken.length)
      this.#printer.receive(taken)
      return { status: 'ok', bytesWritten: taken.length }
    } finally {
      this.underWay--
    }
  }

  /** Lets a transfer that hangs go on. */
  release(): void {
    this.#releaseWrite?.()
  }

  async clearHalt(direction: string, endpoint: number): Promise<void> {
    this.halted.push(`${direction} ${endpoint}`)
  }
}

const PACKET_SIZE = 64
const endpoint = (type: string, direction: string, endpointNumber: number) => ({
  type,
  direction,
  endpointNumber,
  packetSize: PACKET_SIZE,
})

/** From Appendix A of Brother's manual, behind an interface that has nothing to do with printing. */
const PRINTER_INTERFACES = [
  { interfaceNumber: 0, alternate: { endpoints: [endpoint('interrupt', 'in', 3)] } },
  {
    interfaceNumber: 1,
    alternate: { endpoints: [endpoint('bulk', 'in', 1), endpoint('bulk', 'out', 2)] },
  },
]
