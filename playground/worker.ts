/** Runs the code from the editor, away from the page: an endless loop can't freeze the page. */
import * as core from '../src/index.ts'
import type { PrinterConnection } from '../src/index.ts'
import * as protocol from '../src/protocol/index.ts'
import * as virtual from '../src/virtual/index.ts'
import { Inbox } from './inbox.ts'
import type { FromWorker, ToWorker } from './messages.ts'

const send = (message: FromWorker) => postMessage(message)

let calls = 0
const waiting = new Map<number, (answer: ToWorker & { type: 'answer' }) => void>()
const inboxes = new Map<number, Inbox>()

/** Asks the page for something and waits for its answer. */
async function ask(make: (call: number) => FromWorker): Promise<ToWorker & { type: 'answer' }> {
  const call = ++calls
  const answer = await new Promise<ToWorker & { type: 'answer' }>((resolve) => {
    waiting.set(call, resolve)
    send(make(call))
  })
  waiting.delete(call)
  if (answer.error !== undefined) throw new Error(answer.error)
  return answer
}

/** Connects to the printer that the page has chosen: the virtual one, or a real one. */
async function connect(): Promise<PrinterConnection> {
  const incoming = new Inbox()
  const connection = calls + 1
  inboxes.set(connection, incoming)
  const { noResponseHint } = await ask((call) => ({ type: 'open', call }))
  return {
    incoming,
    write: async (data) => {
      await ask((call) => ({ type: 'write', call, connection, data }))
    },
    close: async () => {
      await ask((call) => ({ type: 'close', call, connection }))
      incoming.end()
    },
    ...(noResponseHint ? { noResponseHint } : {}),
  }
}

let image: ImageBitmap | undefined

/** The image that was chosen on the page. */
async function getImage(): Promise<ImageBitmap> {
  if (!image) throw new Error('Choose, paste or drop an image first.')
  return image
}

const inPage = () => {
  throw new Error("In the playground, use connect() from 'playground' instead.")
}
const MODULES: Record<string, object> = {
  'ptouch-web': core,
  'ptouch-web/protocol': protocol,
  'ptouch-web/virtual-printer': virtual,
  'ptouch-web/web-serial': { requestSerialConnection: inPage, openSerialConnection: inPage },
  'ptouch-web/web-usb': { requestUsbConnection: inPage, openUsbConnection: inPage },
  playground: { connect, getImage },
}
Object.assign(globalThis, { playgroundModules: MODULES })

const blobUrl = (code: string) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))

/** Modules that hand on what this worker already has. */
const urls = Object.fromEntries(
  Object.entries(MODULES).map(([name, module]) => {
    const names = Object.keys(module).join(', ')
    const source = `playgroundModules[${JSON.stringify(name)}]`
    return [name, blobUrl(`export const { ${names} } = ${source}`)]
  }),
)

/** Points the imports of the library at these modules. Lines keep their numbers. */
const withImports = (code: string) =>
  code.replace(
    /(\bfrom\s*|\bimport\s*\(?\s*)(['"])([\w/-]+)\2/g,
    (all, before: string, quote: string, name: string) =>
      urls[name] ? `${before}${quote}${urls[name]}${quote}` : all,
  )

function show(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}`
  if (value instanceof Uint8Array) return `Uint8Array(${value.length}) [${value.join(', ')}]`
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}
/** The error in words, with the line in the editor that it comes from. */
function describe(error: unknown, url: string): string {
  if (!(error instanceof Error)) return `Thrown: ${show(error)}`
  const code = 'code' in error ? ` (${String(error.code)})` : ''
  const line = error.stack?.split(`${url}:`)[1]?.match(/^\d+/)?.[0]
  return `${line ? `Line ${line}: ` : ''}${error.message}${code}`
}

async function run(code: string): Promise<void> {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    console[level] = (...values: unknown[]) =>
      send({ type: 'console', text: values.map(show).join(' ') })
  }
  const url = blobUrl(withImports(code))
  addEventListener('unhandledrejection', (event) => {
    send({ type: 'finished', error: describe(event.reason, url) })
  })
  addEventListener('error', (event) => {
    send({ type: 'finished', error: describe(event.error ?? event.message, url) })
  })
  try {
    await import(/* @vite-ignore */ url)
    send({ type: 'finished' })
  } catch (error) {
    send({ type: 'finished', error: describe(error, url) })
  }
}

addEventListener('message', ({ data: message }: MessageEvent<ToWorker>) => {
  switch (message.type) {
    case 'run':
      image = message.image
      void run(message.code)
      break
    case 'answer':
      waiting.get(message.call)?.(message)
      break
    case 'incoming':
      inboxes.get(message.connection)?.push(message.data)
      break
    case 'ended':
      inboxes.get(message.connection)?.end(message.error && new Error(message.error))
      break
  }
})
