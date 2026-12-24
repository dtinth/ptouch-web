import { afterEach, expect, it, vi } from 'vite-plus/test'
import { bitmapFromImageData, PTouchError, PTouchPrinter } from '../../src/index.ts'
import {
  isSerialSupported,
  openSerialConnection,
  requestSerialConnection,
} from '../../src/io/web-serial.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { FakeSerialPort } from './fakes.ts'

afterEach(() => vi.restoreAllMocks())

function drawLabel(text: string) {
  const canvas = new OffscreenCanvas(300, 128)
  const context = canvas.getContext('2d')!
  context.fillStyle = 'white'
  context.fillRect(0, 0, 300, 128)
  context.fillStyle = 'black'
  context.font = '80px sans-serif'
  context.fillText(text, 10, 100)
  return bitmapFromImageData(context.getImageData(0, 0, 300, 128))
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('This should have failed'),
    (error: unknown) => error as PTouchError,
  )

it('finds Web Serial in this browser', () => {
  expect(isSerialSupported()).toBe(true)
})

it('prints a canvas batch on the port that the person picks', async () => {
  const device = new VirtualPrinter()
  const port = new FakeSerialPort(device)
  const requestPort = vi.spyOn(navigator.serial, 'requestPort').mockResolvedValue(port.asPort())
  const printer = await PTouchPrinter.open(await requestSerialConnection())
  const labels = [drawLabel('one'), drawLabel('two')]
  await printer.print(labels)
  expect(requestPort).toHaveBeenCalledOnce()
  expect(labels[0]!.data).toContain(1)
  expect(device.pieces.slice(1).map((piece) => piece.segments[0]?.label)).toEqual(labels)
  expect(device.violations).toEqual([])

  await printer.close()
  expect(port.closed).toBe(1)
})

it('starts a retry clean after a fault in the middle of a label', async () => {
  const device = new VirtualPrinter()
  const port = new FakeSerialPort(device)
  const received: number[] = []
  const receive = device.receive.bind(device)
  vi.spyOn(device, 'receive').mockImplementation((data) => {
    received.push(data.length)
    receive(data)
  })
  const printer = await PTouchPrinter.open(await openSerialConnection(port.asPort()))
  port.writeDelay = 30
  received.length = 0
  const label = {
    width: 1500,
    height: 128,
    data: Uint8Array.from({ length: 1500 * 128 }, (_, i) => (i * 7919 + (i >> 5)) & 1),
  }
  const job = failure(printer.print(label, { compress: false }))
  await vi.waitFor(() => expect(received).toContain(4096))
  device.break('cover-open')
  expect((await job).code).toBe('cover-open')
  device.repair()
  await printer.refreshStatus()
  // Of seven parts, the one that was under way still came. The rest didn't.
  expect(received.filter((length) => length === 4096)).toHaveLength(2)
  await printer.print(label, { compress: false })
  expect(device.pieces.at(-1)?.segments[0]?.label).toEqual(label)
  expect(device.violations).toEqual([])
})

it('can open the same port again after closing', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  for (let i = 1; i <= 2; i++) {
    const printer = await PTouchPrinter.open(await openSerialConnection(port.asPort()))
    await printer.close()
    expect(port.closed).toBe(i)
  }
})

it('tries again when a sleeping printer refuses the first time', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  port.openErrors = [new DOMException('Failed to open serial port.', 'NetworkError')]
  await openSerialConnection(port.asPort())
  expect(port.opened).toBe(1)
})

it('explains a port that does not open', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  const refused = new DOMException('Failed to open serial port.', 'NetworkError')
  port.openErrors = [refused, refused]
  const error = await failure(openSerialConnection(port.asPort()))
  expect(error).toBeInstanceOf(PTouchError)
  expect(error).toMatchObject({ code: 'open-failed', cause: refused })
  expect(error.message).toMatch(/`cu\.`/)
})

it('explains a port that is already open', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  await openSerialConnection(port.asPort())
  const error = await failure(openSerialConnection(port.asPort()))
  expect(error.message).toMatch(/already uses/)
})

it('explains how to pair again when a Mac opens a dead link', async () => {
  const device = new VirtualPrinter()
  vi.spyOn(device, 'receive').mockImplementation(() => {})
  const port = new FakeSerialPort(device)
  const connection = await openSerialConnection(port.asPort())
  const error = await failure(PTouchPrinter.open(connection, { replyTimeout: 5 }))
  expect(error.code).toBe('no-response')
  expect(error.message).toMatch(/pair it again/)
  expect(port.closed).toBe(1)
})

it('closes a port whose writes hang', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  port.stuck = true
  const connection = await openSerialConnection(port.asPort())
  const error = await failure(PTouchPrinter.open(connection, { replyTimeout: 20 }))
  expect(error.code).toBe('no-response')
  expect(port.closed).toBe(1)
})

it('goes on reading after an error that the port survives', async () => {
  const port = new FakeSerialPort(new VirtualPrinter())
  const printer = await PTouchPrinter.open(await openSerialConnection(port.asPort()))
  port.hiccup()
  await expect(printer.refreshStatus()).resolves.toMatchObject({ type: 'reply' })
})

it('reports a printer that goes away, and can still be closed', async () => {
  const device = new VirtualPrinter()
  const port = new FakeSerialPort(device)
  const onDisconnect = vi.fn()
  const printer = await PTouchPrinter.open(await openSerialConnection(port.asPort()), {
    onDisconnect,
  })
  device.disconnect()
  await vi.waitFor(() => expect(onDisconnect).toHaveBeenCalledOnce())
  expect(onDisconnect.mock.calls[0]![0]).toMatchObject({ code: 'disconnected' })
  await printer.close()
})
