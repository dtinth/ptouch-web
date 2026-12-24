import { afterEach, expect, it, vi } from 'vite-plus/test'
import { type Bitmap, PTouchError, PTouchPrinter } from '../../src/index.ts'
import { isUsbSupported, openUsbConnection, requestUsbConnection } from '../../src/io/web-usb.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { FakeUsbDevice } from './fakes.ts'

afterEach(() => vi.restoreAllMocks())

/** A long label that doesn't compress. */
const label: Bitmap = {
  width: 700,
  height: 128,
  data: Uint8Array.from({ length: 700 * 128 }, (_, i) => (i * 7919 + (i >> 5)) & 1),
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('This should have failed'),
    (error: unknown) => error as PTouchError,
  )

it('finds WebUSB in this browser', () => {
  expect(isUsbSupported()).toBe(true)
})

it('prints on the Brother device that the person picks', async () => {
  const device = new VirtualPrinter()
  const usb = new FakeUsbDevice(device)
  const request = vi.spyOn(navigator.usb, 'requestDevice').mockResolvedValue(usb.asDevice())
  const printer = await PTouchPrinter.open(await requestUsbConnection())
  await printer.print(label, { compress: false })

  expect(request).toHaveBeenCalledWith({ filters: [{ vendorId: 0x04f9 }] })
  expect(usb.claimed).toBe(1)
  expect(Math.max(...usb.transfers)).toBe(4096)
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
  expect(device.violations).toEqual([])

  await printer.close()
  expect(usb.opened).toBe(false)
})

it('starts a retry clean after a fault in the middle of a label', async () => {
  const device = new VirtualPrinter()
  const usb = new FakeUsbDevice(device)
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  usb.writeDelay = 30
  usb.transfers = []
  const job = failure(printer.print(label, { compress: false }))
  await vi.waitFor(() => expect(usb.transfers).toContain(4096))
  device.break('cover-open')
  expect((await job).code).toBe('cover-open')
  device.repair()

  // The old label still has a transfer under way.
  expect(usb.underWay).toBe(1)
  await printer.print(label, { compress: false })
  expect(usb.mostUnderWay).toBe(1)
  expect(device.pagesPrinted).toBe(1)
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
  expect(device.violations).toEqual([])
})

it('gives up on a printer that takes no data, and goes on when it does again', async () => {
  const device = new VirtualPrinter()
  const usb = new FakeUsbDevice(device)
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()), {
    replyTimeout: 60,
  })
  usb.stuck = true
  const error = await failure(printer.refreshStatus())
  expect(error.code).toBe('no-response')
  expect(error.message).toMatch(/stopped taking data. Unplug/)
  // Everything waits behind the transfer that hangs, so it must not become a new one.
  expect((await failure(printer.print(label))).code).toBe('no-response')
  expect(usb.mostUnderWay).toBe(1)

  usb.stuck = false
  usb.release()
  await printer.print(label)
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
  expect(device.violations).toEqual([])
})

it('can be closed while the printer takes no data', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter())
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  usb.stuck = true
  const job = failure(printer.print(label))
  await vi.waitFor(() => expect(usb.underWay).toBe(1))
  await printer.close()
  expect((await job).code).toBe('disconnected')
})

it('sends what is written at the same time one after the other', async () => {
  const device = new VirtualPrinter()
  const receive = vi.spyOn(device, 'receive')
  const usb = new FakeUsbDevice(device)
  const connection = await openUsbConnection(usb.asDevice())
  usb.writeDelay = 5
  usb.writeLimit = 2
  await Promise.all([[0, 0, 0], [0, 0], [0]].map((data) => connection.write(new Uint8Array(data))))
  expect(receive.mock.calls.map(([data]) => data.length)).toEqual([2, 1, 2, 1])
  expect(usb.mostUnderWay).toBe(1)
})

it('reads past empty and stalled transfers', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter())
  usb.reads = [
    { status: 'ok', data: new DataView(new ArrayBuffer(0)) },
    { status: 'stall' },
    { status: 'babble' },
  ]
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  expect(printer.status.model).toBe('PT-P710BT')
  expect(usb.halted).toEqual(['in 1', 'in 1'])
})

it('sends the rest when a transfer takes only a part', async () => {
  const device = new VirtualPrinter()
  const usb = new FakeUsbDevice(device)
  usb.writeLimit = 1000
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  await printer.print(label)
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
  expect(device.violations).toEqual([])
})

it('reports a transfer that stalls, and can print after it', async () => {
  const device = new VirtualPrinter()
  const usb = new FakeUsbDevice(device)
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  usb.writeStatus = 'stall'
  const error = await failure(printer.print(label))
  expect(error.code).toBe('no-response')
  expect(error.message).toMatch(/refused the data \(stall\)/)
  expect(usb.halted).toEqual(['out 2'])
  expect(printer.closed).toBe(false)

  usb.writeStatus = 'ok'
  await printer.print(label)
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
})

it('explains a printer that another program uses', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter())
  usb.claimError = new DOMException('Unable to claim interface.', 'NetworkError')
  const error = await failure(openUsbConnection(usb.asDevice()))
  expect(error).toMatchObject({ code: 'open-failed', cause: usb.claimError })
  expect(error.message).toMatch(/Printers & Scanners/)
  expect(usb.opened).toBe(false)
})

it('refuses a device without a two-way printer interface', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter(), [])
  const error = await failure(openUsbConnection(usb.asDevice()))
  expect(error.message).toMatch(/isn't a printer/)
})

it('reports a cable that is pulled out', async () => {
  const device = new VirtualPrinter()
  const onDisconnect = vi.fn()
  await PTouchPrinter.open(await openUsbConnection(new FakeUsbDevice(device).asDevice()), {
    onDisconnect,
  })
  device.disconnect()
  await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledOnce())
})
