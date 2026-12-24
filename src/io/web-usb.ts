import type { PrinterConnection } from '../connection.ts'
import { PTouchError } from '../errors.ts'

/** Brother's USB vendor ID. */
export const BROTHER_VENDOR_ID = 0x04f9

/** USB product IDs from Appendix A of Brother's manual. */
export const USB_PRODUCT_IDS = {
  'PT-E550W': 0x2060,
  'PT-P750W': 0x2062,
  'PT-P710BT': 0x20af,
} as const

const NO_RESPONSE_HINT =
  'Unplug the USB cable, turn the printer off and on, and plug the cable in again.'

/** The printer answers a read at once with nothing when it has nothing to say. */
const IDLE_DELAY = 50

/** Whether this browser has WebUSB. */
export function isUsbSupported(): boolean {
  return 'usb' in navigator
}

/**
 * Lets the person pick a Brother USB device, and opens it. Call this from a click. If the person
 * picks nothing, the browser's `NotFoundError` comes through.
 */
export async function requestUsbConnection(): Promise<PrinterConnection> {
  const filters = [{ vendorId: BROTHER_VENDOR_ID }]
  return openUsbConnection(await navigator.usb.requestDevice({ filters }))
}

/** Opens a device that you already have, for example from `navigator.usb.getDevices()`. */
export async function openUsbConnection(device: USBDevice): Promise<PrinterConnection> {
  try {
    await device.open()
    if (!device.configuration) await device.selectConfiguration(1)
    const endpoints = findEndpoints(device)
    await device.claimInterface(endpoints.interfaceNumber)
    return new UsbConnection(device, endpoints)
  } catch (error) {
    await device.close().catch(() => {})
    if (error instanceof PTouchError) throw error
    throw new PTouchError(
      'open-failed',
      "The printer couldn't be opened over USB. Another program or the system's printer driver may be using it: on a Mac, remove it from Printers & Scanners. On Windows, WebUSB needs the WinUSB driver.",
      { cause: error },
    )
  }
}

interface Endpoints {
  interfaceNumber: number
  input: USBEndpoint
  output: USBEndpoint
}

function findEndpoints(device: USBDevice): Endpoints {
  for (const { interfaceNumber, alternate } of device.configuration?.interfaces ?? []) {
    const bulk = alternate.endpoints.filter((endpoint) => endpoint.type === 'bulk')
    const input = bulk.find((endpoint) => endpoint.direction === 'in')
    const output = bulk.find((endpoint) => endpoint.direction === 'out')
    if (input && output) return { interfaceNumber, input, output }
  }
  throw new PTouchError('open-failed', "This USB device isn't a printer that takes raster data.")
}

class UsbConnection implements PrinterConnection {
  readonly incoming: AsyncIterable<Uint8Array>
  readonly noResponseHint = NO_RESPONSE_HINT
  readonly #device: USBDevice
  readonly #endpoints: Endpoints
  /** Settles when everything that was written so far is sent, or has failed. */
  #sent: Promise<void> = Promise.resolve()
  #closed: Promise<void> | undefined

  constructor(device: USBDevice, endpoints: Endpoints) {
    this.#device = device
    this.#endpoints = endpoints
    this.incoming = this.#read()
  }

  // A queue, and not a WritableStream: that ends for good after one failed write, but a stalled
  // endpoint works again once it is cleared.
  write(data: Uint8Array): Promise<void> {
    const writing = this.#sent.then(() => this.#transfer(data))
    this.#sent = writing.catch(() => {})
    return writing
  }

  async #transfer(data: Uint8Array): Promise<void> {
    const { endpointNumber } = this.#endpoints.output
    for (let offset = 0; offset < data.length;) {
      const { status, bytesWritten } = await this.#device.transferOut(
        endpointNumber,
        data.slice(offset),
      )
      if (status !== 'ok') {
        await this.#device.clearHalt('out', endpointNumber)
        throw new PTouchError('no-response', `The printer refused the data (${status}). Try again.`)
      }
      offset += bytesWritten
    }
  }

  close(): Promise<void> {
    this.#closed ??= this.#device.close()
    return this.#closed
  }

  async *#read(): AsyncGenerator<Uint8Array> {
    const { endpointNumber, packetSize } = this.#endpoints.input
    while (!this.#closed) {
      try {
        // Anything shorter than a packet could be too short for what the printer sends.
        const { data, status } = await this.#device.transferIn(endpointNumber, packetSize)
        if (status !== 'ok') await this.#device.clearHalt('in', endpointNumber)
        if (data && data.byteLength > 0) {
          yield new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        } else {
          await new Promise((resolve) => setTimeout(resolve, IDLE_DELAY))
        }
      } catch (error) {
        if (this.#closed) return
        throw new PTouchError('disconnected', 'The printer disconnected.', { cause: error })
      }
    }
  }
}
