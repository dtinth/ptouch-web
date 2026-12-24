import type { EditorView } from 'codemirror'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { EXAMPLES, IMAGE_EXAMPLE } from '../../playground/examples.ts'
import { startPlayground } from '../../playground/playground.ts'
import { runCode } from '../../playground/run-code.ts'
import { SharedConnection } from '../../playground/shared-connection.ts'
import { PTouchPrinter, tapeOfWidth } from '../../src/index.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { FakeSerialPort } from './fakes.ts'

/** Runs code on a virtual printer. */
async function run(
  code: string,
  device = new VirtualPrinter(),
  timeout = 5_000,
  image?: ImageBitmap,
) {
  const lines: string[] = []
  const { finished } = runCode(code, {
    connect: () => device.connect(),
    // Vite's development server writes a line of its own in each worker.
    onConsole: (text) => text.startsWith('[vite]') || lines.push(text),
    onData: () => {},
    timeout,
    image,
  })
  return { ...(await finished), device, lines }
}

const PRINT = `
import { PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'
const printer = await PTouchPrinter.open(await connect())
const height = printer.tape.printableDots
await printer.print({ width: 200, height, data: new Uint8Array(200 * height).fill(1) })
await printer.close()
`

describe('the examples', () => {
  const PIECES: Record<string, number> = {
    hello: 2,
    thai: 2,
    picture: 2,
    batch: 4,
    'high-resolution': 2,
    protocol: 4,
  }
  const withoutImage = EXAMPLES.filter((example) => example !== IMAGE_EXAMPLE)
  it.each(withoutImage)('$title prints', async ({ id, code }) => {
    const { error, device } = await run(code)
    expect(error).toBeUndefined()
    expect(device.violations).toEqual([])
    expect(device.pieces).toHaveLength(PIECES[id]!)
    const printed = device.pieces.at(-1)!.segments[0]!.label!.data
    expect(printed.includes(1) && printed.includes(0)).toBe(true)
  })

  it.each(withoutImage.filter(({ id }) => id !== 'protocol'))(
    '$title fits narrow tape',
    async ({ code }) => {
      const { error } = await run(code, new VirtualPrinter({ tape: tapeOfWidth(6) }))
      expect(error).toBeUndefined()
    },
  )
})

/** An image with a black frame, one pixel thick, and white inside. */
function framed(width: number, height: number, thickness = 1): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.fillRect(0, 0, width, height)
  context.fillStyle = 'white'
  context.fillRect(thickness, thickness, width - 2 * thickness, height - 2 * thickness)
  return canvas
}

describe('an image', () => {
  /** Prints an image. Returns the label's size, its resolution, and where its black dots are. */
  async function print(width: number, height: number, tapeWidth = 24, thickness = 1) {
    const image = await createImageBitmap(framed(width, height, thickness))
    const device = new VirtualPrinter({ tape: tapeOfWidth(tapeWidth) })
    const { error } = await run(IMAGE_EXAMPLE.code, device, undefined, image)
    expect(error).toBeUndefined()
    expect(device.violations).toEqual([])
    const { label, highResolution } = device.pieces[1]!.segments[0]!
    const { data } = label!
    const rows = Array.from({ length: label!.height }, (_, y) =>
      data.subarray(y * label!.width, (y + 1) * label!.width).reduce((sum, dot) => sum + dot, 0),
    )
    const top = rows.findIndex(Boolean)
    const bottom = rows.findLastIndex(Boolean)
    return { width: label!.width, highResolution, top, bottom, rows }
  }

  it('that fits prints dot for dot, in the middle of the tape', async () => {
    const { rows, ...rest } = await print(300, 100)
    expect(rest).toEqual({ width: 300, highResolution: false, top: 14, bottom: 113 })
    expect(rows.slice(14, 114)).toEqual([300, ...Array.from({ length: 98 }, () => 2), 300])
    expect(await print(300, 128)).toMatchObject({ highResolution: false, top: 0, bottom: 127 })
  })

  it('that is taller than the print area is squished, in high resolution', async () => {
    expect(await print(600, 200, 24, 4)).toMatchObject({
      width: 600,
      highResolution: true,
      top: 14,
      bottom: 113,
    })
    expect(await print(600, 256, 24, 4)).toMatchObject({ width: 600, top: 0, bottom: 127 })
    // Narrower tape: 12 mm has 70 dots.
    expect(await print(300, 100, 12, 4)).toMatchObject({
      width: 300,
      highResolution: true,
      top: 10,
      bottom: 59,
    })
  })

  it('that is still too tall gets smaller, and keeps its shape', async () => {
    // 1024 pixels squished to 512 dots, and then to a quarter.
    expect(await print(2048, 1024, 24, 20)).toMatchObject({
      width: 512,
      highResolution: true,
      top: 0,
      bottom: 127,
    })
  })
})

describe('running code', () => {
  it('shows what the code writes to the console', async () => {
    const { lines } = await run(
      "console.log('a', 1, { b: [2] }, new Uint8Array(2)); console.warn()",
    )
    expect(lines).toEqual(['a 1 {"b":[2]} Uint8Array(2) [0, 0]', ''])
  })

  it('says which line failed', async () => {
    expect((await run("\n\nthrow new Error('Oh no')")).error).toBe('Line 3: Oh no')
    expect(
      (await run('setTimeout(() => {\n  nothing()\n})\nawait new Promise(() => {})')).error,
    ).toBe('Line 2: nothing is not defined')
    expect((await run('let a = ;')).error).toMatch(/Unexpected token/)
  })

  it("passes on the library's errors with their code", async () => {
    const { error } = await run(PRINT, new VirtualPrinter({ tape: null }))
    expect(error).toMatch(/no-tape/)
  })

  it('explains connections that a worker can’t open', async () => {
    const code = "import { requestSerialConnection } from 'ptouch-web/web-serial'\n"
    const { error } = await run(`${code}await requestSerialConnection()`)
    expect(error).toMatch(/use connect\(\) from 'playground'/)
  })

  it('stops an endless loop', async () => {
    expect((await run('while (true) {}', undefined, 300)).error).toMatch(/still ran after 0.3 s/)
  })
})

describe('SharedConnection', () => {
  it('serves one run after another', async () => {
    const device = new VirtualPrinter()
    const shared = new SharedConnection(device.connect(), () => {})
    for (let i = 1; i <= 2; i++) {
      const { finished } = runCode(PRINT, {
        connect: () => shared.open(),
        onConsole: () => {},
        onData: () => {},
      })
      expect(await finished).toEqual({})
      expect(device.pagesPrinted).toBe(i)
    }
  })

  it('takes nothing more from a run that is over', async () => {
    const shared = new SharedConnection(new VirtualPrinter().connect(), () => {})
    const old = shared.open()
    const printer = await PTouchPrinter.open(shared.open())
    await expect(old.write(new Uint8Array(1))).rejects.toThrow(/closed/)
    await printer.refreshStatus()
  })

  it('tells the run and the page when the printer is gone', async () => {
    const device = new VirtualPrinter()
    const onLost = vi.fn()
    const shared = new SharedConnection(device.connect(), onLost)
    const printer = await PTouchPrinter.open(shared.open())
    device.disconnect()
    await vi.waitFor(() => expect(onLost).toHaveBeenCalledOnce())
    await expect(printer.refreshStatus()).rejects.toMatchObject({ code: 'disconnected' })
    expect(() => shared.open()).toThrow(/disconnected/)
  })
})

describe('the page', () => {
  let root: HTMLElement
  let editor: EditorView

  const open = () => {
    editor = startPlayground(root, { delay: 10 })
  }
  beforeEach(() => {
    localStorage.clear()
    root = document.createElement('div')
    document.body.append(root)
    open()
  })
  afterEach(() => {
    editor.destroy()
    root.remove()
    vi.restoreAllMocks()
  })

  const text = (selector: string) => root.querySelector(selector)!.textContent
  const captions = () =>
    [...root.querySelectorAll('.pieces figcaption')].map((caption) => caption.textContent)
  const type = (code: string) =>
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } })
  const choose = (selector: string, value: string) => {
    const select = root.querySelector<HTMLSelectElement>(selector)!
    select.value = value
    select.dispatchEvent(new Event('change'))
  }

  it('shows the tape, and follows the code', async () => {
    await vi.waitFor(() => expect(captions()).toHaveLength(2))
    expect(text('.log')).toContain('phase-change, printing')
    type(PRINT.replace('200, height', '360, height').replace('200 *', '360 *'))
    // 360 dots and two margins of 14.
    await vi.waitFor(() => expect(captions()).toEqual(['blank, 24.6 mm', '54.8 mm']))
    choose('[data-example]', 'batch')
    await vi.waitFor(() => expect(captions()).toHaveLength(4))
    expect(text('.console')).toContain('Label 3 of 3: done')
  })

  it('keeps the last tape while the code is broken', async () => {
    await vi.waitFor(() => expect(captions()).toHaveLength(2))
    type('const a =')
    await vi.waitFor(() => expect(text('.problem')).toMatch(/Unexpected end/))
    expect(captions()).toHaveLength(2)
    expect(root.querySelector('.pieces')!.classList).toContain('old')
  })

  it('uses the chosen tape', async () => {
    await vi.waitFor(() => expect(captions()).toHaveLength(2))
    const heights = () => [...root.querySelectorAll('canvas')].map((canvas) => canvas.height)
    choose('[data-tape]', '12')
    await vi.waitFor(() => expect(heights()).toEqual([84, 84]))
  })

  it('prints on a real printer only when asked', async () => {
    const device = new VirtualPrinter({ tape: tapeOfWidth(12) })
    const port = new FakeSerialPort(device)
    vi.spyOn(navigator.serial, 'requestPort').mockResolvedValue(port.asPort())
    const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
    type(PRINT)
    button('[data-connect="bluetooth"]').click()
    await vi.waitFor(() => expect(text('.message')).toBe('Connected: PT-P710BT, 12 mm tape.'))
    expect(root.querySelector<HTMLSelectElement>('[data-tape]')!.value).toBe('12')
    type(PRINT.replaceAll('200', '300'))
    await vi.waitFor(() => expect(captions()).toEqual(['blank, 24.6 mm', '46.3 mm']))
    expect(device.pieces).toHaveLength(0)

    for (let times = 1; times <= 2; times++) {
      button('[data-print]').click()
      expect(button('[data-print]').disabled).toBe(true)
      await vi.waitFor(() => expect(text('.message')).toBe('Printed.'))
      expect(device.pieces).toHaveLength(2 * times)
    }
    expect(port.opened).toBe(1)
    button('[data-disconnect]').click()
    await vi.waitFor(() => expect(port.closed).toBe(1))
    expect(button('[data-print]').hidden).toBe(true)
  })

  describe('takes an image', () => {
    const file = async (canvas = framed(300, 100), name = 'frame.png') =>
      new File([await canvas.convertToBlob()], name, { type: 'image/png' })
    const transfer = (...items: (File | string)[]) => {
      const data = new DataTransfer()
      for (const item of items) {
        if (typeof item === 'string') data.items.add(item, 'text/plain')
        else data.items.add(item)
      }
      return data
    }
    const code = () => editor.state.doc.toString()
    const printed = (length: string) =>
      vi.waitFor(() => expect(captions()).toEqual(['blank, 24.6 mm', length]))

    it('from a file', async () => {
      const input = root.querySelector<HTMLInputElement>('input[type=file]')!
      input.files = transfer(await file()).files
      input.dispatchEvent(new Event('change'))
      await printed('46.3 mm') // 300 dots and the margins
      expect(text('.image-message')).toBe('frame.png: 300 × 100 pixels')
      expect(text('.console')).toContain('300 × 100 pixels, printed as 300 × 100 dots')
      expect(code()).toBe(IMAGE_EXAMPLE.code)
      expect(root.querySelector<HTMLSelectElement>('[data-example]')!.value).toBe('image')
    })

    it('from the clipboard, also while the editor has the focus', async () => {
      const paste = (data: DataTransfer) => {
        const event = { clipboardData: data, bubbles: true, cancelable: true }
        editor.contentDOM.dispatchEvent(new ClipboardEvent('paste', event))
      }
      editor.focus()
      paste(transfer(await file(framed(400, 200, 4))))
      await printed('32.2 mm') // 400 half dots and the margins
      expect(code()).toBe(IMAGE_EXAMPLE.code)

      // Changes in the code stay when the next image comes.
      type(IMAGE_EXAMPLE.code.replace('threshold: 128', 'threshold: 100'))
      paste(transfer(await file()))
      await printed('46.3 mm')
      expect(code()).toContain('threshold: 100')

      type('')
      paste(transfer('// text'))
      expect(code()).toBe('// text')
    })

    it('from a drop', async () => {
      const dataTransfer = transfer(await file())
      const over = new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true })
      document.body.dispatchEvent(over)
      expect(over.defaultPrevented).toBe(true)
      root.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
      await printed('46.3 mm')
    })

    it('but not a broken one', async () => {
      const broken = new File(['nothing'], 'broken.png', { type: 'image/png' })
      const event = { dataTransfer: transfer(broken), bubbles: true, cancelable: true }
      root.dispatchEvent(new DragEvent('drop', event))
      await vi.waitFor(() =>
        expect(text('.image-message')).toBe('broken.png can’t be read as an image.'),
      )
    })
  })

  it('remembers the code', async () => {
    type('// mine')
    await vi.waitFor(() => expect(text('.pieces')).toBe('Nothing was printed.'))
    editor.destroy()
    open()
    expect(editor.state.doc.toString()).toBe('// mine')
    expect(root.querySelector<HTMLSelectElement>('[data-example]')!.value).toBe('')
  })
})
