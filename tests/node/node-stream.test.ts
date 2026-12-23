import { once } from 'node:events'
import { connect, createServer, type Socket } from 'node:net'
import { afterEach, expect, it } from 'vite-plus/test'
import { type PrinterConnection, PTouchPrinter } from '../../src/index.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { noise } from './fixtures.ts'

// Proves that the connection interface is enough for Node.js: a plain socket is all that it needs.
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((clean) => clean()))

async function serve(device: VirtualPrinter): Promise<number> {
  const server = createServer((socket) => {
    const { incoming } = device.connect()
    socket.on('data', (chunk) => device.receive(chunk))
    void (async () => {
      for await (const chunk of incoming) socket.write(chunk)
    })()
  })
  cleanup.push(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}

function socketConnection(socket: Socket): PrinterConnection {
  return {
    incoming: socket,
    write: (data) =>
      new Promise((resolve, reject) => {
        socket.write(data, (error) => (error ? reject(error) : resolve()))
      }),
    close: async () => void socket.destroy(),
  }
}

it('prints a batch over a Node.js socket', async () => {
  const device = new VirtualPrinter()
  const socket = connect(await serve(device), '127.0.0.1')
  await once(socket, 'connect')
  const printer = await PTouchPrinter.open(socketConnection(socket))
  cleanup.push(() => void printer.close())

  const labels = [noise(300, 128, 1), noise(400, 128, 2)]
  await printer.print(labels)
  expect(device.pieces.slice(1).map((piece) => piece.segments[0]?.label)).toEqual(labels)
  expect(device.violations).toEqual([])
})
