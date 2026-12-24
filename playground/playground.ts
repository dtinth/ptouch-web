import { javascript } from '@codemirror/lang-javascript'
import { basicSetup, EditorView } from 'codemirror'
import { PTouchPrinter, type Tape, TAPES, tapeOfWidth } from '../src/index.ts'
import { isSerialSupported, requestSerialConnection } from '../src/io/web-serial.ts'
import { isUsbSupported, requestUsbConnection } from '../src/io/web-usb.ts'
import { StatusReader } from '../src/protocol/index.ts'
import { type TapePiece, VirtualPrinter } from '../src/virtual/index.ts'
import { Log } from '../test-bench/log.ts'
import { errorText } from '../test-bench/session.ts'
import { tapeView } from '../test-bench/tape-view.ts'
import { EXAMPLES, IMAGE_EXAMPLE } from './examples.ts'
import { imageFileIn, readImage } from './image.ts'
import { type Run, runCode } from './run-code.ts'
import { SharedConnection } from './shared-connection.ts'

const PAGE = `
  <header>
    <h1>ptouch-web playground</h1>
    <p>Paste an image or change the code, and see the tape that would come out. A virtual printer draws it, so you need no real one.</p>
    <nav>
      <a href="https://github.com/dtinth/ptouch-web#readme">Read the guide</a>
      <a href="../">Test a real printer</a>
    </nav>
  </header>
  <section class="image">
    <h2>Print an image</h2>
    <label>
      <input type="file" accept="image/*" aria-label="Choose an image">
      <span>or paste it, or drop it anywhere on this page.</span>
    </label>
    <p class="image-message" role="status"></p>
    <ul>
      <li>Up to <span data-dots></span> pixels tall: one pixel is one dot, in the middle of the tape.</li>
      <li>Taller: it counts as 360 dpi, so its height is squished to half, in high resolution.</li>
      <li>Still too tall: the whole image gets smaller, until it fits.</li>
    </ul>
  </section>
  <div class="columns">
    <section class="code" aria-label="Code">
      <div class="settings">
        <label class="field">Example <select data-example></select></label>
        <label class="field">Tape <select data-tape></select></label>
      </div>
      <div class="editor"></div>
    </section>
    <section class="output" aria-label="Result">
      <p class="problem bad" role="alert"></p>
      <div class="pieces"></div>
      <h2>Console</h2>
      <pre class="console"></pre>
      <details>
        <summary>Data to and from the printer</summary>
        <pre class="log"></pre>
      </details>
      <h2>Print it for real</h2>
      <div class="buttons">
        <button data-print hidden>Print on the real printer</button>
        <button data-stop class="quiet" hidden>Stop</button>
        <button data-connect="bluetooth" class="quiet">Connect over Bluetooth</button>
        <button data-connect="usb" class="quiet">Connect over USB</button>
        <button data-disconnect class="quiet" hidden>Disconnect</button>
      </div>
      <p class="message" role="status"></p>
    </section>
  </div>
`

const KEY = 'ptouch-web playground'
/** Code that waits forever, for example for an answer that never comes, must not run forever. */
const PREVIEW_TIMEOUT = 5_000

export interface PlaygroundOptions {
  /** How long to wait after a change before the code runs, in milliseconds. */
  delay?: number
}

/** Fills `root` with the playground. Returns its editor. */
export function startPlayground(
  root: HTMLElement,
  { delay = 400 }: PlaygroundOptions = {},
): EditorView {
  root.innerHTML = PAGE
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const exampleSelect = $<HTMLSelectElement>('[data-example]')
  const tapeSelect = $<HTMLSelectElement>('[data-tape]')
  exampleSelect.append(...EXAMPLES.map(({ id, title }) => new Option(title, id)))
  tapeSelect.append(...TAPES.map(({ widthMm }) => new Option(`${widthMm} mm`, String(widthMm))))
  tapeSelect.value = '24'
  const fileInput = $<HTMLInputElement>('input[type=file]')

  let run: Run | undefined
  let image: ImageBitmap | undefined
  let shared: SharedConnection | undefined
  let state: 'idle' | 'connecting' | 'printing' = 'idle'

  const say = (text: string, bad = false) => {
    $('.message').textContent = text
    $('.message').classList.toggle('bad', bad)
  }

  const refresh = () => {
    const busy = state !== 'idle'
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
      const supported = button.dataset['connect'] === 'usb' ? isUsbSupported() : isSerialSupported()
      button.hidden = shared !== undefined
      button.disabled = busy || !supported
    }
    $('[data-print]').hidden = $('[data-disconnect]').hidden = !shared
    $<HTMLButtonElement>('[data-print]').disabled = busy
    $<HTMLButtonElement>('[data-disconnect]').disabled = busy
    $('[data-stop]').hidden = state !== 'printing'
    exampleSelect.disabled = tapeSelect.disabled = fileInput.disabled = state === 'printing'
  }

  /** Runs the code once, and shows what it writes to the console and to the printer. */
  const start = (connect: () => ReturnType<VirtualPrinter['connect']>, timeout?: number): Run => {
    run?.stop()
    for (const selector of ['.console', '.log', '.problem']) $(selector).textContent = ''
    const log = new Log((line) => $('.log').append(`${line}\n`))
    const reader = new StatusReader()
    return (run = runCode(editor.state.doc.toString(), {
      connect,
      image,
      onConsole: (text) => $('.console').append(`${text}\n`),
      onData: (direction, data) => {
        log.data(direction, data)
        if (direction === 'in') for (const status of reader.push(data)) log.status(status)
      },
      ...(timeout === undefined ? {} : { timeout }),
    }))
  }

  const preview = async () => {
    if (state === 'printing') return
    const tape: Tape = tapeOfWidth(Number(tapeSelect.value))
    $('[data-dots]').textContent = String(tape.printableDots)
    const device = new VirtualPrinter({ tape })
    const current = start(() => device.connect(), PREVIEW_TIMEOUT)
    const { error } = await current.finished
    if (run !== current) return // something newer runs
    run = undefined
    const { held } = device
    const length = held.reduce((sum, segment) => sum + segment.length, 0)
    const inside: TapePiece | undefined =
      held.length > 0 ? { tape, segments: held, length } : undefined
    const nothing = device.pieces.length === 0 && !inside
    $('.problem').textContent = [error, ...device.violations].filter(Boolean).join('\n')
    // While someone types, the code is broken most of the time. Keep the last tape until there is a new one.
    if (error && nothing) $('.pieces').classList.add('old')
    else {
      $('.pieces').classList.remove('old')
      $('.pieces').replaceChildren(
        nothing ? 'Nothing was printed.' : tapeView(device.pieces, inside),
      )
    }
  }

  const connect = async (kind: string) => {
    state = 'connecting'
    refresh()
    say('')
    try {
      const connection = await (kind === 'usb' ? requestUsbConnection() : requestSerialConnection())
      say('Waiting for the printer to answer…')
      const opened = new SharedConnection(connection, (error) => {
        if (shared !== opened) return
        shared = undefined
        if (state !== 'printing') say(errorText(error), true)
        refresh()
      })
      try {
        const printer = await PTouchPrinter.open(opened.open())
        const { model, media } = printer.status
        await printer.close()
        shared = opened
        const tape = media?.tape
        say(
          `Connected: ${model ?? 'unknown model'}, ${media ? `${tape?.widthMm ?? media.widthCode} mm tape` : 'no tape'}.`,
        )
        if (tape && tapeSelect.value !== String(tape.widthMm)) {
          tapeSelect.value = String(tape.widthMm)
          void preview()
        }
      } catch (error) {
        await opened.close().catch(() => {})
        throw error
      }
    } catch (error) {
      const nothingPicked = error instanceof DOMException && error.name === 'NotFoundError'
      say(nothingPicked ? 'No printer was picked.' : errorText(error), true)
    } finally {
      state = 'idle'
      refresh()
    }
  }

  const print = async () => {
    state = 'printing'
    refresh()
    say('Printing…')
    const { error } = await start(() => {
      if (!shared) throw new Error('The printer disconnected.')
      return shared.open()
    }).finished
    run = undefined
    state = 'idle'
    say(error ?? 'Printed.', error !== undefined)
    refresh()
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const changed = () => {
    save(editor.state.doc.toString())
    clearTimeout(timer)
    timer = setTimeout(preview, delay)
  }
  const editor = new EditorView({
    parent: $('.editor'),
    doc: load() ?? EXAMPLES.find(({ id }) => id === 'hello')!.code,
    extensions: [
      basicSetup,
      javascript(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': 'Code' }),
      EditorView.updateListener.of((update) => update.docChanged && changed()),
    ],
  })

  /** One step for undo, so that nobody loses their own code. */
  const setCode = (code: string) =>
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } })

  const useImage = async (file: File) => {
    if (state === 'printing') return
    const message = $('.image-message')
    message.classList.remove('bad')
    try {
      image = await readImage(file)
      message.textContent = `${file.name}: ${image.width} × ${image.height} pixels`
    } catch {
      message.textContent = `${file.name} can’t be read as an image.`
      message.classList.add('bad')
      return
    }
    // Code that already prints the image may have changes in it, so keep it.
    if (editor.state.doc.toString().includes('getImage()')) await preview()
    else {
      exampleSelect.value = IMAGE_EXAMPLE.id
      setCode(IMAGE_EXAMPLE.code)
    }
  }
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (file) void useImage(file)
    fileInput.value = '' // so that the same file can be chosen again after a change
  })
  // Paste and drop work anywhere, before the editor sees them. Text still goes to the editor.
  const take = (event: ClipboardEvent | DragEvent, data: DataTransfer | null) => {
    const file = root.isConnected && imageFileIn(data)
    if (!file) return
    event.preventDefault()
    event.stopPropagation()
    void useImage(file)
  }
  document.addEventListener('paste', (event) => take(event, event.clipboardData), true)
  document.addEventListener('drop', (event) => take(event, event.dataTransfer), true)
  document.addEventListener('dragover', (event) => {
    if (root.isConnected && event.dataTransfer?.types.includes('Files')) event.preventDefault()
  })

  const known = EXAMPLES.find(({ code }) => code === editor.state.doc.toString())
  if (known) exampleSelect.value = known.id
  else exampleSelect.selectedIndex = -1
  exampleSelect.addEventListener('change', () => {
    setCode(EXAMPLES.find(({ id }) => id === exampleSelect.value)!.code)
  })
  tapeSelect.addEventListener('change', preview)
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
    button.addEventListener('click', () => connect(button.dataset['connect']!))
  }
  $('[data-print]').addEventListener('click', print)
  $('[data-stop]').addEventListener('click', () => run?.stop())
  $('[data-disconnect]').addEventListener('click', async () => {
    const closing = shared
    shared = undefined
    await closing?.close()
    say('Disconnected.')
    refresh()
  })

  if (!isSerialSupported() && !isUsbSupported()) {
    say('This browser can’t reach a printer. Use Chrome or Edge on a computer.')
  }
  refresh()
  void preview()
  return editor
}

function load(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? undefined
  } catch {
    return undefined
  }
}

function save(code: string): void {
  try {
    localStorage.setItem(KEY, code)
  } catch {
    // The page still works. It only forgets the code on reload.
  }
}
