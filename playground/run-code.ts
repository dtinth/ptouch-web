import type { PrinterConnection } from '../src/index.ts'
import type { FromWorker, ToWorker } from './messages.ts'

export interface RunOptions {
  /** Called when the code asks for a printer. */
  connect: () => PrinterConnection
  /** What `getImage()` gives to the code. */
  image?: ImageBitmap | undefined
  onConsole: (text: string) => void
  onData: (direction: 'in' | 'out', data: Uint8Array) => void
  /** Stops the code after this many milliseconds. */
  timeout?: number
}

export interface Run {
  /** Settles when the code ends, with the reason if something went wrong. Never rejects. */
  readonly finished: Promise<{ error?: string }>
  stop(): void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Runs code from the editor in a worker of its own. The connection to the printer stays here. */
export function runCode(code: string, options: RunOptions): Run {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  const connections = new Map<number, PrinterConnection>()
  const send = (message: ToWorker) => worker.postMessage(message)
  let resolve!: (result: { error?: string }) => void
  const finished = new Promise<{ error?: string }>((settle) => (resolve = settle))

  const finish = (result: { error?: string }) => {
    clearTimeout(timer)
    worker.terminate()
    for (const connection of connections.values()) void connection.close().catch(() => {})
    connections.clear()
    resolve(result)
  }
  const { timeout } = options
  const timer = setTimeout(
    () =>
      finish({ error: `Stopped, because the code still ran after ${timeout! / 1000} seconds.` }),
    timeout ?? 2 ** 31 - 1,
  )

  const forward = async (id: number, connection: PrinterConnection) => {
    try {
      for await (const data of connection.incoming) {
        options.onData('in', data)
        send({ type: 'incoming', connection: id, data })
      }
      send({ type: 'ended', connection: id })
    } catch (error) {
      send({ type: 'ended', connection: id, error: messageOf(error) })
    }
  }

  const answer = async (message: Extract<FromWorker, { call: number }>) => {
    const { call } = message
    try {
      if (message.type === 'open') {
        const connection = options.connect()
        connections.set(call, connection)
        void forward(call, connection)
        const { noResponseHint } = connection
        send({ type: 'answer', call, ...(noResponseHint ? { noResponseHint } : {}) })
        return
      }
      const connection = connections.get(message.connection)
      if (message.type === 'write') {
        if (!connection) throw new Error('This connection was closed.')
        options.onData('out', message.data)
        await connection.write(message.data)
      } else {
        connections.delete(message.connection)
        await connection?.close()
      }
      send({ type: 'answer', call })
    } catch (error) {
      send({ type: 'answer', call, error: messageOf(error) })
    }
  }

  worker.addEventListener('message', ({ data: message }: MessageEvent<FromWorker>) => {
    if (message.type === 'console') options.onConsole(message.text)
    else if (message.type === 'finished') {
      finish(message.error === undefined ? {} : { error: message.error })
    } else void answer(message)
  })
  worker.addEventListener('error', (event) => {
    finish({ error: event.message || 'The code could not be started.' })
  })
  send({ type: 'run', code, ...(options.image ? { image: options.image } : {}) })
  return { finished, stop: () => finish({ error: 'Stopped.' }) }
}
