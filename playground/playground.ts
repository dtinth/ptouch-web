import {
  type PrintOptions,
  type PrinterConnection,
  PTouchPrinter,
  TAPES,
  tapeOfWidth,
} from '../src/index.ts'
import { isSerialSupported, requestSerialConnection } from '../src/io/web-serial.ts'
import { isUsbSupported, requestUsbConnection } from '../src/io/web-usb.ts'
import { LIMITS, MAX_CUT_OFFSET } from '../src/protocol/index.ts'
import { VirtualPrinter } from '../src/virtual/index.ts'
import { Log } from '../test-bench/log.ts'
import { errorText } from '../test-bench/session.ts'
import { tapeView } from '../test-bench/tape-view.ts'
import { imageFilesIn, type ImageJob, labelsFromImages, readImage } from './image.ts'

/** The files that show the cut offset. `scripts/draw-cut-test.mjs` draws them. */
export const CUT_TEST = [
  new URL('../docs/cut-test/cut-test-1.png', import.meta.url).href,
  new URL('../docs/cut-test/cut-test-2.png', import.meta.url).href,
  new URL('../docs/cut-test/cut-test-3.png', import.meta.url).href,
]
const isCutTest = (name: string) => /^cut-test-\d/.test(name)

const PAGE = `
  <header>
    <h1>ptouch-web playground</h1>
    <p>Print your images on label tape. You see the tape first, and you need no printer for that.</p>
    <nav>
      <a href="https://github.com/dtinth/ptouch-web#readme">Read the guide</a>
      <a href="../">Test a real printer</a>
    </nav>
  </header>
  <section class="image">
    <label>
      <input type="file" accept="image/*" multiple aria-label="Choose images">
      <span>or paste them, or drop them anywhere on this page.</span>
    </label>
    <ul>
      <li>Taller than wide: it is turned to the left, if its label is then at least 1 inch long.</li>
      <li>Up to <span data-dots></span> pixels tall: one pixel is one dot, in the middle of the tape.</li>
      <li>Taller: it counts as 360 dpi, so its height is squished to half, in high resolution.</li>
      <li>Still too tall: the whole image gets smaller, until it fits.</li>
      <li>Each image is one label, and goes to the end of the queue. Files that you add together go by name.</li>
    </ul>
  </section>
  <div class="settings">
    <label class="field">Tape <select data-tape></select></label>
    <label class="field">Margin, in dots <input data-margin type="number" min="0" max="${LIMITS.normal.maxMargin}"></label>
    <label class="field">Cut offset, in dots <input data-offset type="number" min="${-MAX_CUT_OFFSET}" max="${MAX_CUT_OFFSET}"></label>
  </div>
  <section class="output" aria-label="Tape">
    <p class="problem bad" role="alert"></p>
    <div class="pieces"></div>
    <ul class="images" role="status"></ul>
    <p class="note"></p>
    <div class="buttons"><button data-clear class="quiet" hidden>Clear the queue</button></div>
  </section>
  <section class="output" aria-label="Printer">
    <div class="buttons">
      <button data-print hidden>Print</button>
      <button data-stop class="quiet" hidden>Stop</button>
      <button data-connect="bluetooth">Connect over Bluetooth</button>
      <button data-connect="usb">Connect over USB</button>
      <button data-disconnect class="quiet" hidden>Disconnect</button>
    </div>
    <p class="message" role="status"></p>
    <details>
      <summary>Data to and from the printer</summary>
      <pre class="log"></pre>
    </details>
  </section>
  <section class="cut-test">
    <h2>Are the cuts in the wrong place?</h2>
    <p>Some printers always cut a little early or late. These images, for 24 mm tape, show how much.</p>
    <ol>
      <li>Save the three images, and drop them together on this page, while the queue is empty. Or <button data-cut-test class="quiet">load them here</button>
        <div class="files"></div>
      </li>
      <li>Print them. The page sets the margin and the cut offset to 0 for this.</li>
      <li>On the second and the third label, look at the edge next to the numbers. The highest number with a bar at that edge is your cut offset. If the two labels differ, use the number in the middle: a cut can lean a little.</li>
      <li>Set the cut offset, and print them again. Now both numbers are 0, or as far below 0 as above it.</li>
    </ol>
  </section>
`

const KEY = 'ptouch-web cut offset'
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** Fills `root` with the playground. Returns a function that takes it away. */
export function startPlayground(root: HTMLElement): () => void {
  root.innerHTML = PAGE
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const tapeSelect = $<HTMLSelectElement>('[data-tape]')
  const marginInput = $<HTMLInputElement>('[data-margin]')
  const offsetInput = $<HTMLInputElement>('[data-offset]')
  const fileInput = $<HTMLInputElement>('input[type=file]')
  tapeSelect.append(...TAPES.map(({ widthMm }) => new Option(`${widthMm} mm`, String(widthMm))))
  tapeSelect.value = '24'
  marginInput.value = String(LIMITS.normal.defaultMargin)
  offsetInput.value = loadOffset()

  /** The queue. */
  let images: { name: string; image: ImageBitmap }[] = []
  /** The margin from before the cut test, while the queue holds only that. */
  let usualMargin: string | undefined
  let printer: PTouchPrinter | undefined
  let state: 'idle' | 'connecting' | 'printing' = 'idle'
  let stopping: AbortController | undefined
  const log = new Log((line) => $('.log').append(`${line}\n`))

  const say = (text: string, bad = false) => {
    $('.message').textContent = text
    $('.message').classList.toggle('bad', bad)
    if (text) log.add(text)
  }

  const refresh = () => {
    const busy = state !== 'idle'
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
      const supported = button.dataset['connect'] === 'usb' ? isUsbSupported() : isSerialSupported()
      button.hidden = printer !== undefined
      button.disabled = busy || !supported
    }
    $('[data-print]').hidden = $('[data-disconnect]').hidden = !printer
    $<HTMLButtonElement>('[data-print]').disabled = busy || images.length === 0
    $<HTMLButtonElement>('[data-disconnect]').disabled = busy
    $('[data-stop]').hidden = state !== 'printing'
    $('[data-clear]').hidden = images.length === 0
  }

  /** What to print now, with every setting. */
  const makeJob = (): ImageJob & { options: PrintOptions } => {
    const tape = tapeOfWidth(Number(tapeSelect.value))
    const job = labelsFromImages(
      images.map(({ image }) => image),
      tape,
    )
    const { highResolution } = job
    // The page has normal dots everywhere, because that is what someone can measure on the tape.
    const margin = marginInput.valueAsNumber * (highResolution ? 2 : 1)
    return { ...job, options: { highResolution, margin, cutOffset: offsetInput.valueAsNumber } }
  }

  const noteAboutCutTest = (): string => {
    if (usualMargin === undefined) {
      return images.some(({ name }) => isCutTest(name))
        ? 'The cut test needs the queue for itself. Clear the queue, and add its images again.'
        : ''
    }
    const saved = loadOffset()
    return saved === '0' || offsetInput.value !== '0'
      ? ''
      : `The cut test starts with a cut offset of 0. Yours, ${saved}, comes back when you clear the queue.`
  }

  let previews = 0
  const preview = async () => {
    const id = ++previews
    const tape = tapeOfWidth(Number(tapeSelect.value))
    $('[data-dots]').textContent = String(tape.printableDots)
    $('.note').textContent = noteAboutCutTest()
    if (images.length === 0) {
      for (const selector of ['.images', '.problem']) $(selector).textContent = ''
      $('.pieces').textContent = 'The tape shows here.'
      $('.pieces').classList.remove('old')
      return
    }
    let problem = ''
    const cutsEarlyBy = offsetInput.valueAsNumber || 0
    // The printer that the cut offset is right for.
    const device = new VirtualPrinter({ tape, cutsEarlyBy })
    try {
      const { labels, highResolution, options } = makeJob()
      $('.images').replaceChildren(
        ...labels.map(({ width, height, rotated }, index) => {
          const { name, image } = images[index]!
          const item = document.createElement('li')
          item.textContent =
            `${name}: ${image.width} × ${image.height} pixels, ${rotated ? 'turned to the left, ' : ''}` +
            `printed as ${width} × ${height} dots${highResolution ? ' in high resolution' : ''}`
          return item
        }),
      )
      const virtual = await PTouchPrinter.open(device.connect())
      await virtual.print(
        labels.map(({ bitmap }) => bitmap),
        options,
      )
      await virtual.close()
    } catch (error) {
      problem = errorText(error)
    }
    if (id !== previews) return // something newer is on its way
    $('.problem').textContent = problem
    $('.pieces').classList.toggle('old', problem !== '')
    if (!problem) $('.pieces').replaceChildren(tapeView(device.pieces, undefined))
  }

  /** Goes with every change of the queue. */
  const queueChanged = async () => {
    const onlyCutTest = images.length > 0 && images.every(({ name }) => isCutTest(name))
    if (onlyCutTest && usualMargin === undefined) {
      usualMargin = marginInput.value
      marginInput.value = offsetInput.value = '0'
    } else if (!onlyCutTest && usualMargin !== undefined) {
      marginInput.value = usualMargin
      offsetInput.value = loadOffset()
      usualMargin = undefined
    }
    refresh()
    await preview()
  }

  const addImages = async (files: readonly File[]) => {
    const read: typeof images = []
    for (const file of files) {
      try {
        read.push({ name: file.name, image: await readImage(file) })
      } catch {
        $('.problem').textContent = `${file.name} can’t be read as an image.`
        return
      }
    }
    images = [...images, ...read]
    await queueChanged()
  }
  /** One after the other, so that a small image can't overtake a large one from before. */
  let adding = Promise.resolve()
  const useImages = (files: readonly File[]) => (adding = adding.then(() => addImages(files)))

  const connect = async (kind: string) => {
    state = 'connecting'
    refresh()
    say('')
    try {
      const connection: PrinterConnection = await (kind === 'usb'
        ? requestUsbConnection()
        : requestSerialConnection())
      say('Waiting for the printer to answer…')
      printer = await PTouchPrinter.open(connection, {
        onData: (direction, data) => log.data(direction, data),
        onStatus: (status) => log.status(status),
        onDisconnect: (error) => {
          printer = undefined
          say(errorText(error), true)
          refresh()
        },
      })
      const { model, media } = printer.status
      say(
        `Connected: ${model ?? 'unknown model'}, ${media ? `${media.tape?.widthMm ?? media.widthCode} mm tape` : 'no tape'}.`,
      )
      if (media?.tape) await useTape(media.tape.widthMm)
    } catch (error) {
      const nothingPicked = error instanceof DOMException && error.name === 'NotFoundError'
      say(nothingPicked ? 'No printer was picked.' : errorText(error), true)
    } finally {
      state = 'idle'
      refresh()
    }
  }

  /** Shows the labels on this tape. Says whether it was another tape before. */
  const useTape = async (widthMm: number): Promise<boolean> => {
    if (tapeSelect.value === String(widthMm)) return false
    tapeSelect.value = String(widthMm)
    await preview()
    return true
  }

  const print = async () => {
    if (!printer) return
    state = 'printing'
    stopping = new AbortController()
    const { signal } = stopping
    refresh()
    say('Printing…')
    try {
      await printer.refreshStatus()
      const { widthMm } = printer.tape
      if (await useTape(widthMm)) {
        say(`The printer has ${widthMm} mm tape. Check the labels above, and print again.`, true)
        return
      }
      const { labels, options } = makeJob()
      await printer.print(
        labels.map(({ bitmap }) => bitmap),
        {
          ...options,
          signal,
          onProgress: ({ index, total }) => say(`Printing label ${index + 1} of ${total}…`),
        },
      )
      say(`Printed ${plural(labels.length, 'label')}.`)
    } catch (error) {
      if (!signal.aborted || printer?.closed !== false) say(errorText(error), true)
      else {
        // The last label is still inside.
        await printer.feedAndCut().catch(() => {})
        say('Stopped.')
      }
    } finally {
      state = 'idle'
      refresh()
    }
  }

  fileInput.addEventListener('change', () => {
    const files = imageFilesIn(fileInput)
    fileInput.value = '' // so that the same file can be chosen again after a change
    void useImages(files)
  })
  // Paste and drop work anywhere on the page.
  const listening = new AbortController()
  const { signal } = listening
  const take = (event: Event, data: DataTransfer | null) => {
    const files = imageFilesIn(data)
    if (files.length === 0) return
    event.preventDefault()
    void useImages(files)
  }
  document.addEventListener('paste', (event) => take(event, event.clipboardData), { signal })
  document.addEventListener('drop', (event) => take(event, event.dataTransfer), { signal })
  document.addEventListener(
    'dragover',
    (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    },
    { signal },
  )

  for (const input of [tapeSelect, marginInput]) input.addEventListener('input', preview)
  offsetInput.addEventListener('input', () => {
    if (offsetInput.validity.valid && offsetInput.value !== '') saveOffset(offsetInput.value)
    void preview()
  })
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
    button.addEventListener('click', () => connect(button.dataset['connect']!))
  }
  $('[data-print]').addEventListener('click', print)
  $('[data-clear]').addEventListener('click', () => {
    images = []
    void queueChanged()
  })
  $('[data-stop]').addEventListener('click', () => stopping?.abort())
  $('[data-disconnect]').addEventListener('click', async () => {
    const closing = printer
    printer = undefined
    await closing?.close()
    say('Disconnected.')
    refresh()
  })

  const cutTestName = (index: number) => `cut-test-${index + 1}.png`
  $('.files').append(
    ...CUT_TEST.map((url, index) => {
      const link = document.createElement('a')
      link.href = url
      link.download = cutTestName(index)
      const picture = document.createElement('img')
      picture.src = url
      picture.alt = `Save ${link.download}`
      link.append(picture)
      return link
    }),
  )
  $('[data-cut-test]').addEventListener('click', async () => {
    const files = CUT_TEST.map(async (url, index) => {
      const data = await (await fetch(url)).blob()
      return new File([data], cutTestName(index), { type: 'image/png' })
    })
    await useImages(await Promise.all(files))
    $('.output').scrollIntoView({ block: 'center' })
  })

  if (!isSerialSupported() && !isUsbSupported()) {
    say('This browser can’t reach a printer. Use Chrome or Edge on a computer.')
  }
  refresh()
  void preview()
  return () => {
    listening.abort()
    root.replaceChildren()
  }
}

/** The cut offset belongs to the printer, so it stays for the next visit. */
function loadOffset(): string {
  try {
    return localStorage.getItem(KEY) ?? '0'
  } catch {
    return '0'
  }
}

function saveOffset(offset: string): void {
  try {
    localStorage.setItem(KEY, offset)
  } catch {
    // The page still works. It only forgets the number on reload.
  }
}
