import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { imageFilesIn, labelsFromImages, readImage } from '../../playground/image.ts'
import { CUT_TEST, startPlayground } from '../../playground/playground.ts'
import { PTouchPrinter, tapeOfWidth } from '../../src/index.ts'
import { type TapePiece, VirtualPrinter } from '../../src/virtual/index.ts'
import { FakeSerialPort } from './fakes.ts'

/** An image with a black frame and white inside. */
function framed(width: number, height: number, thickness = 1): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.fillRect(0, 0, width, height)
  context.fillStyle = 'white'
  context.fillRect(thickness, thickness, width - 2 * thickness, height - 2 * thickness)
  return canvas
}

const pngFile = async (canvas: OffscreenCanvas, name: string) =>
  new File([await canvas.convertToBlob()], name, { type: 'image/png' })

function transfer(...files: File[]): DataTransfer {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  return data
}

const cutTestFiles = () =>
  Promise.all(
    CUT_TEST.map(async (url, index) => {
      const data = await (await fetch(url)).blob()
      return new File([data], `cut-test-${index + 1}.png`, { type: 'image/png' })
    }),
  )

const NUMBERS = Array.from({ length: 15 }, (_, row) => row - 3)

/** Does what the label says: finds the highest number with a bar at the edge. */
function readCutTest({ segments }: TapePiece, numbers: readonly number[]): number | undefined {
  // What each row has in the first two dots of the piece: the printer's gap can be one of them.
  const edge = (row: number) => {
    const y = 8 + row * 8
    let x = 0
    for (const { label, gap, margin, length } of segments) {
      for (; x < 2 && label && x < length; x++) {
        const column = x - gap - margin
        if (column >= 0 && label.data[y * label.width + column]) return true
      }
      x = Math.max(x, 0)
      if (x >= 2) break
    }
    return false
  }
  const touched = numbers.filter((_, row) => edge(row))
  return touched.length > 0 ? Math.max(...touched) : undefined
}

describe('a label from an image', () => {
  /** The size of the label, its resolution, and the rows and columns that its black dots reach. */
  const label = (width: number, height: number, { tape = 24, thickness = 1 } = {}) => {
    const image = framed(width, height, thickness).transferToImageBitmap()
    const { labels, highResolution } = labelsFromImages([image], tapeOfWidth(tape))
    return { ...extent(labels[0]!.bitmap), highResolution }
  }
  const extent = (bitmap: { width: number; height: number; data: Uint8Array }) => {
    const dots = [...bitmap.data.keys()].filter((i) => bitmap.data[i])
    const rows = dots.map((i) => Math.floor(i / bitmap.width))
    return {
      width: bitmap.width,
      height: bitmap.height,
      top: rows[0],
      bottom: rows.at(-1),
      black: dots.length,
    }
  }

  it('has a dot for each pixel, in the middle of the tape', () => {
    expect(label(300, 100)).toEqual({
      width: 300,
      height: 128,
      top: 14,
      bottom: 113,
      black: 2 * 300 + 2 * 98,
      highResolution: false,
    })
    expect(label(50, 128)).toMatchObject({ top: 0, bottom: 127, highResolution: false })
  })

  it.each([
    [600, 200, 24, { width: 600, height: 128, top: 14, bottom: 113 }],
    [600, 256, 24, { width: 600, height: 128, top: 0, bottom: 127 }],
    [600, 100, 12, { width: 600, height: 70, top: 10, bottom: 59 }],
  ])('squishes %i × %i pixels on %i mm tape', (width, height, tape, expected) => {
    const actual = label(width, height, { tape, thickness: 4 })
    expect(actual).toMatchObject({ ...expected, highResolution: true })
  })

  it('makes the whole image smaller if it is still too tall', () => {
    const actual = label(2000, 1024, { thickness: 24 })
    const expected = { width: 500, height: 128, top: 0, bottom: 127, highResolution: true }
    expect(actual).toMatchObject(expected)
  })

  it('keeps the size of an image that fits next to a taller one', () => {
    const images = [framed(300, 100), framed(600, 200, 4)].map((c) => c.transferToImageBitmap())
    const { labels, highResolution } = labelsFromImages(images, tapeOfWidth(24))
    expect(highResolution).toBe(true)
    expect(labels.map(({ bitmap }) => extent(bitmap))).toMatchObject([
      { width: 600, top: 14, bottom: 113, black: 2 * (2 * 300 + 2 * 98) },
      { width: 600, top: 14, bottom: 113 },
    ])
  })

  it.each([
    // Exactly an inch, and a pixel less.
    [100, 180, 24, { rotated: true, width: 180, height: 100, highResolution: false }],
    [100, 179, 24, { rotated: false, width: 100, height: 90, highResolution: true }],
    [200, 360, 24, { rotated: true, width: 360, height: 100, highResolution: true }],
    [200, 359, 24, { rotated: false, width: 143, height: 128, highResolution: true }],
    // It fits as it is.
    [20, 128, 24, { rotated: false, width: 20, height: 128, highResolution: false }],
    // Too tall even at half its height, so what counts is the length after it gets smaller.
    [1024, 1440, 24, { rotated: true, width: 360, height: 128, highResolution: true }],
    [1024, 1436, 24, { rotated: false, width: 183, height: 128, highResolution: true }],
    // The same image can be long enough on one tape and too short on another.
    [100, 200, 12, { rotated: false, width: 70, height: 70, highResolution: true }],
    [100, 200, 24, { rotated: true, width: 200, height: 100, highResolution: false }],
    // Wide and square images stay.
    [400, 100, 24, { rotated: false, width: 400, height: 100, highResolution: false }],
    [400, 400, 24, { rotated: false, width: 256, height: 128, highResolution: true }],
  ])('turns %i × %i pixels only if it makes sense on %i mm tape', (w, h, tape, expected) => {
    const image = framed(w, h).transferToImageBitmap()
    const { labels, highResolution } = labelsFromImages([image], tapeOfWidth(tape))
    const { width, height, rotated } = labels[0]!
    expect({ width, height, rotated, highResolution }).toEqual(expected)
  })

  it('turns the top of an image to the end that comes out first', () => {
    const canvas = new OffscreenCanvas(128, 200)
    const context = canvas.getContext('2d')!
    context.fillRect(0, 0, 1, 1) // top left
    context.fillRect(126, 0, 2, 1) // top right
    context.fillRect(0, 197, 1, 3) // bottom left
    const { labels } = labelsFromImages([canvas.transferToImageBitmap()], tapeOfWidth(24))
    const { data, width } = labels[0]!.bitmap
    const dots = [...data.keys()].filter((i) => data[i])
    expect(dots.map((i) => [i % width, Math.floor(i / width)])).toEqual([
      [0, 0], // the top right corner is now at the top left
      [0, 1],
      [0, 127],
      [197, 127],
      [198, 127],
      [199, 127],
    ])
  })

  it('has the order of the file names', () => {
    const names = ['label-10.png', 'label-9.png', 'notes.txt', 'label-1.png']
    const files = names.map((name) => {
      return new File([''], name, { type: name.endsWith('png') ? 'image/png' : 'text/plain' })
    })
    const sorted = imageFilesIn(transfer(...files)).map(({ name }) => name)
    expect(sorted).toEqual(['label-1.png', 'label-9.png', 'label-10.png'])
  })
})

describe('the cut test', () => {
  /** Prints the test on a printer with a bad cutter, and reads both labels. */
  async function readings(cutsEarlyBy: number, cutOffset: number) {
    const images = await Promise.all((await cutTestFiles()).map(readImage))
    const { labels, highResolution } = labelsFromImages(images, tapeOfWidth(24))
    expect(highResolution).toBe(false)
    const device = new VirtualPrinter({ cutsEarlyBy })
    const printer = await PTouchPrinter.open(device.connect())
    const options = { margin: 0, cutOffset }
    await printer.print(
      labels.map(({ bitmap }) => bitmap),
      options,
    )
    expect(device.violations).toEqual([])
    const [, , second, third] = device.pieces
    return [readCutTest(second!, NUMBERS), readCutTest(third!, NUMBERS.toReversed())]
  }

  it.each(NUMBERS)('shows %i, and that number corrects the cuts', async (early) => {
    expect(await readings(early, 0)).toEqual([early, early])
    expect(await readings(early, early)).toEqual([0, 0])
  })
})

describe('the page', () => {
  let root: HTMLElement
  let stop: () => void

  beforeEach(() => {
    localStorage.clear()
    root = document.createElement('div')
    document.body.append(root)
    stop = startPlayground(root)
  })
  afterEach(() => {
    stop()
    root.remove()
    vi.restoreAllMocks()
  })

  const text = (selector: string) => root.querySelector(selector)!.textContent
  const items = () => [...root.querySelectorAll('.images li')].map((item) => item.textContent)
  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!
  const input = (selector: string) => root.querySelector<HTMLInputElement>(selector)!
  const set = (selector: string, value: string) => {
    input(selector).value = value
    input(selector).dispatchEvent(new Event('input'))
  }
  const drop = (...files: File[]) => {
    const event = { dataTransfer: transfer(...files), bubbles: true, cancelable: true }
    document.body.dispatchEvent(new DragEvent('drop', event))
  }
  const shows = (...captions: string[]) =>
    vi.waitFor(() => {
      const shown = [...root.querySelectorAll('.pieces figcaption')].map((c) => c.textContent)
      expect(shown).toEqual(['blank, 24.6 mm', ...captions])
    })

  it('takes files', async () => {
    input('input[type=file]').files = transfer(await pngFile(framed(300, 100), 'frame.png')).files
    input('input[type=file]').dispatchEvent(new Event('change'))
    await shows('46.3 mm') // 300 dots and two margins of 14
    expect(items()).toEqual(['frame.png: 300 × 100 pixels, printed as 300 × 100 dots'])
  })

  it('takes what is pasted', async () => {
    const clipboardData = transfer(await pngFile(framed(400, 200, 4), 'image.png'))
    const event = { clipboardData, bubbles: true, cancelable: true }
    document.body.dispatchEvent(new ClipboardEvent('paste', event))
    await shows('32.2 mm') // 400 half dots and the margins
    expect(items()).toEqual([
      'image.png: 400 × 200 pixels, printed as 400 × 100 dots in high resolution',
    ])
  })

  it('takes several files that are dropped, one label each', async () => {
    const dataTransfer = transfer(await pngFile(framed(300, 100), 'a.png'))
    const over = new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true })
    document.body.dispatchEvent(over)
    expect(over.defaultPrevented).toBe(true)

    const second = await pngFile(framed(300, 100), 'label 2.png')
    drop(second, await pngFile(framed(400, 100), 'label 1.png'))
    await shows('60.4 mm', '46.4 mm')
    expect(items().map((item) => item.split(':')[0])).toEqual(['label 1.png', 'label 2.png'])
  })

  it('says which file is broken, and keeps the labels', async () => {
    const good = await pngFile(framed(300, 100), 'good.png')
    drop(good)
    await shows('46.3 mm')
    drop(good, new File(['nothing'], 'broken.png', { type: 'image/png' })) // neither is added
    await vi.waitFor(() => {
      expect(text('.problem')).toBe('broken.png can’t be read as an image.')
    })
    await shows('46.3 mm')
  })

  it('follows the settings', async () => {
    drop(await pngFile(framed(300, 60), 'frame.png'))
    await shows('46.3 mm')
    set('[data-margin]', '0')
    await shows('42.3 mm')
    set('[data-margin]', '-1')
    await vi.waitFor(() => expect(text('.problem')).toMatch(/margin must be 0 to 900/))
    set('[data-margin]', '14')
    set('[data-tape]', '12')
    await vi.waitFor(() => {
      const heights = [...root.querySelectorAll('canvas')].map((canvas) => canvas.height)
      expect(heights).toEqual([84, 84])
    })
    expect(text('.problem')).toBe('')
  })

  it('prints on a real printer', async () => {
    const device = new VirtualPrinter({ tape: tapeOfWidth(12) })
    const port = new FakeSerialPort(device)
    vi.spyOn(navigator.serial, 'requestPort').mockResolvedValue(port.asPort())
    button('[data-connect="bluetooth"]').click()
    await vi.waitFor(() => expect(text('.message')).toBe('Connected: PT-P710BT, 12 mm tape.'))
    expect(input('[data-tape]').value).toBe('12')
    expect(button('[data-print]').disabled).toBe(true)

    drop(await pngFile(framed(300, 60), 'a.png'), await pngFile(framed(300, 60), 'b.png'))
    await shows('46.3 mm', '46.4 mm')
    expect(device.pieces).toHaveLength(0)
    button('[data-print]').click()
    expect(button('[data-print]').disabled).toBe(true)
    await vi.waitFor(() => expect(text('.message')).toBe('Printed 2 labels.'))
    expect(device.pieces).toHaveLength(3)
    expect(device.violations).toEqual([])
    expect(text('.log')).toContain('phase-change, printing')

    // Someone changes the tape between two prints.
    device.loadTape(tapeOfWidth(24))
    button('[data-print]').click()
    await vi.waitFor(() => expect(text('.message')).toMatch(/has 24 mm tape. Check the labels/))
    expect(device.pieces).toHaveLength(3)
    button('[data-print]').click()
    await vi.waitFor(() => expect(text('.message')).toBe('Printed 2 labels.'))
    expect(port.opened).toBe(1)

    button('[data-disconnect]').click()
    await vi.waitFor(() => expect(port.closed).toBe(1))
    expect(button('[data-print]').hidden).toBe(true)
  })

  it('stops between two labels, and notices when the printer goes away', async () => {
    const device = new VirtualPrinter({ msPerLine: 1 })
    const port = new FakeSerialPort(device)
    vi.spyOn(navigator.serial, 'requestPort').mockResolvedValue(port.asPort())
    button('[data-connect="bluetooth"]').click()
    await vi.waitFor(() => expect(text('.message')).toMatch(/^Connected/))
    drop(await pngFile(framed(200, 60), 'a.png'), await pngFile(framed(200, 60), 'b.png'))
    await shows('32.2 mm', '32.3 mm')
    button('[data-print]').click()
    await vi.waitFor(() => expect(text('.message')).toBe('Printing label 1 of 2…'))
    button('[data-stop]').click()
    await vi.waitFor(() => expect(text('.message')).toBe('Stopped.'))
    expect(device.held).toEqual([])
    expect(device.pieces.filter(({ segments }) => segments.some((s) => s.label))).toHaveLength(1)

    port.lose()
    await vi.waitFor(() => expect(text('.message')).toMatch(/disconnected/))
    expect(button('[data-connect="bluetooth"]').hidden).toBe(false)
  })

  it('prints the cut test again with the offset that it gave', async () => {
    const device = new VirtualPrinter({ cutsEarlyBy: 5 })
    const port = new FakeSerialPort(device)
    vi.spyOn(navigator.serial, 'requestPort').mockResolvedValue(port.asPort())
    button('[data-connect="bluetooth"]').click()
    await vi.waitFor(() => expect(text('.message')).toMatch(/^Connected/))
    drop(...(await cutTestFiles()))
    await vi.waitFor(() => expect(items()).toHaveLength(3))
    const print = async () => {
      const before = device.pieces.length
      button('[data-print]').click()
      await vi.waitFor(() => expect(text('.message')).toBe('Printed 3 labels.'))
      const [, , second, third] = device.pieces.slice(before)
      return [readCutTest(second!, NUMBERS), readCutTest(third!, NUMBERS.toReversed())]
    }
    expect(await print()).toEqual([5, 5])
    set('[data-offset]', '5')
    expect(await print()).toEqual([0, 0])
    expect(input('[data-offset]').value).toBe('5')
  })

  const settings = () => ['[data-margin]', '[data-offset]'].map((name) => input(name).value)
  const names = () => items().map((item) => item.split(':')[0])

  it('adds to the queue, until it is cleared', async () => {
    const paste = (file: File) => {
      const event = { clipboardData: transfer(file), bubbles: true, cancelable: true }
      document.body.dispatchEvent(new ClipboardEvent('paste', event))
    }
    expect(button('[data-clear]').hidden).toBe(true)
    // All at once: the order stays, although the first image takes longer to read.
    paste(await pngFile(framed(3000, 1000, 24), 'z.png'))
    drop(await pngFile(framed(300, 100), 'c.png'), await pngFile(framed(300, 100), 'b.png'))
    input('input[type=file]').files = transfer(await pngFile(framed(300, 100), 'a.png')).files
    input('input[type=file]').dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(names()).toEqual(['z.png', 'b.png', 'c.png', 'a.png']))
    await vi.waitFor(() => expect(root.querySelectorAll('.pieces figure')).toHaveLength(5))

    button('[data-clear]').click()
    await vi.waitFor(() => expect(text('.pieces')).toBe('The tape shows here.'))
    expect(items()).toEqual([])
    expect(button('[data-clear]').hidden).toBe(true)
    drop(await pngFile(framed(300, 100), 'new.png'))
    await shows('46.3 mm')
    expect(names()).toEqual(['new.png'])
  })

  it('sets the numbers for the cut test, and puts them back', async () => {
    set('[data-margin]', '20')
    set('[data-offset]', '3')
    button('[data-cut-test]').click()
    await vi.waitFor(() => expect(items()).toHaveLength(3))
    expect(settings()).toEqual(['0', '0'])
    expect(text('.note')).toMatch(/Yours, 3, comes back/)
    expect([...root.querySelectorAll('.files a')].map((a) => a.getAttribute('download'))).toEqual([
      'cut-test-1.png',
      'cut-test-2.png',
      'cut-test-3.png',
    ])

    // More of the same doesn't touch a new offset.
    set('[data-offset]', '5')
    expect(text('.note')).toBe('')
    drop(...(await cutTestFiles()))
    await vi.waitFor(() => expect(items()).toHaveLength(6))
    expect(settings()).toEqual(['0', '5'])

    button('[data-clear]').click()
    await vi.waitFor(() => expect(items()).toHaveLength(0))
    expect(settings()).toEqual(['20', '5'])

    // The offset belongs to the printer, so the page still has it next time.
    stop()
    stop = startPlayground(root)
    expect(settings()).toEqual(['14', '5'])
  })

  it('leaves the numbers alone when the cut test is not alone', async () => {
    set('[data-offset]', '5')
    drop(await pngFile(framed(300, 100), 'mine.png'))
    await vi.waitFor(() => expect(items()).toHaveLength(1))
    drop(...(await cutTestFiles()))
    await vi.waitFor(() => expect(items()).toHaveLength(4))
    expect(settings()).toEqual(['14', '5'])
    expect(text('.note')).toMatch(/needs the queue for itself/)

    button('[data-clear]').click()
    drop(...(await cutTestFiles()))
    await vi.waitFor(() => expect(settings()).toEqual(['0', '0']))
    drop(await pngFile(framed(300, 100), 'mine.png'))
    await vi.waitFor(() => expect(items()).toHaveLength(4))
    expect(settings()).toEqual(['14', '5'])
    expect(text('.note')).toMatch(/needs the queue for itself/)
  })
})
