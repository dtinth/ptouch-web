import type { EditorView } from 'codemirror'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { EXAMPLES } from '../../playground/examples.ts'
import { startPlayground } from '../../playground/playground.ts'
import { runCode } from '../../playground/run-code.ts'
import { SharedConnection } from '../../playground/shared-connection.ts'
import { PTouchPrinter, tapeOfWidth } from '../../src/index.ts'
import { VirtualPrinter } from '../../src/virtual/index.ts'
import { FakeSerialPort } from './fakes.ts'

/** Runs code on a virtual printer. */
async function run(code: string, device = new VirtualPrinter(), timeout = 5_000) {
  const lines: string[] = []
  const { finished } = runCode(code, {
    connect: () => device.connect(),
    // Vite's development server writes a line of its own in each worker.
    onConsole: (text) => text.startsWith('[vite]') || lines.push(text),
    onData: () => {},
    timeout,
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
  it.each(EXAMPLES)('$title prints', async ({ id, code }) => {
    const { error, device } = await run(code)
    expect(error).toBeUndefined()
    expect(device.violations).toEqual([])
    expect(device.pieces).toHaveLength(PIECES[id]!)
    const printed = device.pieces.at(-1)!.segments[0]!.label!.data
    expect(printed.includes(1) && printed.includes(0)).toBe(true)
  })

  it.each(EXAMPLES.filter(({ id }) => id !== 'protocol'))(
    '$title fits narrow tape',
    async ({ code }) => {
      const { error } = await run(code, new VirtualPrinter({ tape: tapeOfWidth(6) }))
      expect(error).toBeUndefined()
    },
  )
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

  it('remembers the code', async () => {
    type('// mine')
    await vi.waitFor(() => expect(text('.pieces')).toBe('Nothing was printed.'))
    editor.destroy()
    open()
    expect(editor.state.doc.toString()).toBe('// mine')
    expect(root.querySelector<HTMLSelectElement>('[data-example]')!.value).toBe('')
  })
})
