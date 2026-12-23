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

it('reads past empty and stalled transfers', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter())
  usb.reads = [{ status: 'ok', data: new DataView(new ArrayBuffer(0)) }, { status: 'stall' }]
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  expect(printer.status.model).toBe('PT-P710BT')
  expect(usb.halted).toEqual(['in 1'])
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

it('reports a transfer that fails', async () => {
  const usb = new FakeUsbDevice(new VirtualPrinter())
  const printer = await PTouchPrinter.open(await openUsbConnection(usb.asDevice()))
  usb.writeStatus = 'stall'
  const error = await failure(printer.print(label))
  expect(error.code).toBe('disconnected')
  expect(usb.halted).toEqual(['out 2'])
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
