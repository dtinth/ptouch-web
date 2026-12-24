import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  type PrinterConnection,
  type PrinterOptions,
  type PrintProgress,
  PTouchError,
  PTouchPrinter,
  tapeOfWidth,
} from '../../src/index.ts'
import { encodePages, encodeReset, StatusReader } from '../../src/protocol/index.ts'
import { VirtualPrinter, type VirtualPrinterOptions } from '../../src/virtual/index.ts'
import { blank, hex, noise, RECORDED_PRINT } from './fixtures.ts'

const labels = [noise(200, 128, 1), noise(300, 128, 2), noise(250, 128, 3)]

async function setup(printerOptions: VirtualPrinterOptions = {}, options: PrinterOptions = {}) {
  const device = new VirtualPrinter(printerOptions)
  const printer = await PTouchPrinter.open(device.connect(), options)
  return { device, printer }
}

/** The error that a promise fails with. */
async function failure(promise: Promise<unknown>): Promise<PTouchError> {
  const error = await promise.then(
    () => expect.fail('This should have failed'),
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(PTouchError)
  return error as PTouchError
}

/** Printed labels, piece by piece. */
const printed = (device: VirtualPrinter) =>
  device.pieces.map((piece) => piece.segments.map((segment) => segment.label))

afterEach(() => vi.useRealTimers())

describe('open', () => {
  it('reads the status', async () => {
    const { printer } = await setup()
    expect(printer.status.model).toBe('PT-P710BT')
    expect(printer.tape).toBe(tapeOfWidth(24))
  })

  it('works without tape, so that a person can be told to put some in', async () => {
    const { device, printer } = await setup({ tape: null })
    expect(printer.status.faults).toEqual(['no-tape'])
    expect(() => printer.tape).toThrow(PTouchError)
    device.loadTape(tapeOfWidth(12))
    await printer.refreshStatus()
    expect(printer.tape.widthMm).toBe(12)
  })

  /** A connection that takes everything. `answer` decides what comes back. */
  function fakeConnection(answer: (requests: number) => Uint8Array | undefined) {
    let send!: (chunk: Uint8Array) => void
    let end!: () => void
    const incoming = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (chunk) => controller.enqueue(chunk)
        end = () => controller.close()
      },
    })
    let requests = 0
    const close = vi.fn(async () => end())
    const connection: PrinterConnection = {
      incoming,
      close,
      noResponseHint: 'Pair it again.',
      write: async (data) => {
        if (data.length !== 3) return
        const reply = answer(++requests)
        if (reply) send(reply)
      },
    }
    return { connection, close, requests: () => requests }
  }

  it('asks again when the printer is slow to wake up', async () => {
    const { connection, requests } = fakeConnection((n) =>
      n < 3 ? undefined : RECORDED_PRINT.reply,
    )
    const printer = await PTouchPrinter.open(connection, { replyTimeout: 5 })
    expect(requests()).toBe(3)
    expect(printer.status.type).toBe('reply')
  })

  it('gives advice and closes the connection when nothing answers', async () => {
    const { connection, close } = fakeConnection(() => undefined)
    const error = await failure(PTouchPrinter.open(connection, { replyTimeout: 5 }))
    expect(error.code).toBe('no-response')
    expect(error.message).toMatch(/didn't answer. Pair it again\.$/)
    expect(close).toHaveBeenCalledOnce()
  })

  it('says so when something else answers', async () => {
    const { connection } = fakeConnection(() => hex('FF 55 02 00 EE 10'))
    const error = await failure(PTouchPrinter.open(connection, { replyTimeout: 5 }))
    expect(error.message).toMatch(/^Something answered, but not/)
  })
})

describe('print', () => {
  it.each([true, false])('prints a label that matches (compress: %s)', async (compress) => {
    const { device, printer } = await setup()
    await printer.print(labels[0]!, { compress })
    expect(printed(device)).toEqual([[null], [labels[0]]])
    expect(device.violations).toEqual([])
  })

  it.each([3.5, 6, 9, 12, 18, 24])('prints on %s mm tape', async (width) => {
    const tape = tapeOfWidth(width)
    const { device, printer } = await setup({ tape })
    const label = noise(200, tape.printableDots)
    await printer.print(label)
    expect(printed(device)).toEqual([[null], [label]])
    expect(device.violations).toEqual([])
  })

  it('prints in high resolution', async () => {
    const { device, printer } = await setup()
    const long = noise(8000, 128) // too long for normal resolution
    await expect(printer.print(long)).rejects.toThrow(RangeError)
    await printer.print(long, { highResolution: true })
    expect(device.pieces.at(-1)).toMatchObject({ length: 4028, segments: [{ label: long }] })
    expect(device.violations).toEqual([])
  })

  it('prints a batch as one job, with one blank lead-in', async () => {
    const { device, printer } = await setup()
    const progress: PrintProgress[] = []
    await printer.print(labels, { onProgress: (p) => progress.push(p) })
    expect(printed(device)).toEqual([[null], [labels[0]], [labels[1]], [labels[2]]])
    expect(device.pieces.map((piece) => piece.length)).toEqual([174, 228, 329, 279])
    expect(device.violations).toEqual([])
    expect(progress.map((p) => `${p.index + 1}/${p.total} ${p.state}`)).toEqual([
      '1/3 sending',
      '1/3 printing',
      '1/3 done',
      '2/3 sending',
      '2/3 printing',
      '2/3 done',
      '3/3 sending',
      '3/3 printing',
      '3/3 done',
    ])
  })

  it("waits for each label before it sends the next, as Brother's manual asks", async () => {
    const { device, printer } = await setup({ msPerLine: 0.05 })
    await printer.print(labels)
    expect(device.pagesPrinted).toBe(3)
    expect(device.violations).toEqual([])
  })

  it("prints one strip with one cut with cut: 'end'", async () => {
    const { device, printer } = await setup()
    await printer.print(labels, { cut: 'end' })
    expect(printed(device)).toEqual([[null, ...labels]])
  })

  it('leaves the same gap between labels as a real printer, but none before a job', async () => {
    const { device, printer } = await setup()
    await printer.print(labels, { margin: 0, cut: 'end' })
    await printer.print(labels[0]!, { margin: 0 })
    const lengths = device.pieces.map((piece) => piece.segments.map((segment) => segment.length))
    expect(lengths).toEqual([[174, 200, 301, 251], [174], [200]])
  })

  it('leaves the last label inside with chain, and the next job pushes it out', async () => {
    const { device, printer } = await setup()
    await printer.print(labels.slice(0, 2), { chain: true })
    expect(printed(device)).toEqual([[null], [labels[0]]])
    expect(device.held.map((segment) => segment.label)).toEqual([labels[1]])

    await printer.print(labels[2]!)
    // No second blank lead-in.
    expect(printed(device)).toEqual([[null], [labels[0]], [labels[1]], [labels[2]]])
    expect(device.held).toEqual([])
  })

  it('pushes a held label out with feedAndCut', async () => {
    const { device, printer } = await setup()
    await printer.print(labels[0]!, { chain: true })
    await printer.feedAndCut()
    expect(printed(device)).toEqual([[null], [labels[0]]])
    expect(device.violations).toEqual([])
  })

  it('does nothing for an empty batch', async () => {
    const { device, printer } = await setup()
    await printer.print([])
    expect(device.pagesPrinted).toBe(0)
  })

  it('checks the whole batch before it prints anything', async () => {
    const { device, printer } = await setup()
    await expect(printer.print([labels[0]!, blank(200, 70)])).rejects.toThrow(RangeError)
    expect(device.pagesPrinted).toBe(0)
  })

  it('notices that the tape was changed', async () => {
    const { device, printer } = await setup()
    device.loadTape(tapeOfWidth(12))
    await expect(printer.print(labels[0]!)).rejects.toThrow(/12 mm tape prints 70/)
  })

  it('refuses a second job while one is running', async () => {
    const { printer } = await setup()
    const first = printer.print(labels)
    expect((await failure(printer.print(labels))).code).toBe('busy')
    expect((await failure(printer.refreshStatus())).code).toBe('busy')
    await first
    await printer.print(labels[0]!)
  })

  it('stops between labels when it is aborted', async () => {
    const { device, printer } = await setup()
    const controller = new AbortController()
    const job = printer.print(labels, {
      signal: controller.signal,
      onProgress: ({ index, state }) => {
        if (index === 1 && state === 'printing') controller.abort()
      },
    })
    await expect(job).rejects.toThrow(expect.objectContaining({ name: 'AbortError' }))
    expect(device.pagesPrinted).toBe(2)
    await printer.print(labels[2]!)
    expect(device.violations).toEqual([])
  })

  describe('with a printer that leaves out messages', () => {
    /** Answers every page with the recorded messages that `keep` picks. */
    async function openTerse(keep: (type: string) => boolean) {
      const { whilePrinting, reply } = RECORDED_PRINT
      const messages = new StatusReader().push(
        Uint8Array.from(whilePrinting.flatMap((chunk) => [...chunk])),
      )
      const incoming = new TransformStream<Uint8Array, Uint8Array>()
      const writer = incoming.writable.getWriter()
      const send = (chunk: Uint8Array) => void writer.write(chunk)
      return PTouchPrinter.open({
        incoming: incoming.readable,
        close: async () => {},
        write: async (data) => {
          if (data.length === 3) send(reply)
          if (data.at(-1) !== 0x1a) return
          for (const { type, raw } of messages) if (keep(type)) send(raw)
        },
      })
    }

    it('goes on when no "printing completed" comes', async () => {
      const printer = await openTerse((type) => type !== 'printing-completed')
      await printer.print(labels[0]!)
    })

    it('goes on after "printing completed" when no phase change comes', async () => {
      const printer = await openTerse((type) => type === 'printing-completed')
      vi.useFakeTimers()
      const job = printer.print(labels[0]!)
      await vi.advanceTimersByTimeAsync(2_000)
      await job
    })
  })
})

describe('faults', () => {
  it.each([
    ['no-tape', /cover is open/],
    ['cutter-jam', /jammed/],
    ['wrong-tape', /power button/],
    ['overheating', /cool down/],
  ] as const)('reports %s before printing', async (fault, message) => {
    const { device, printer } = await setup()
    device.break(fault)
    const error = await failure(printer.print(labels[0]!))
    expect(error.code).toBe(fault)
    expect(error.message).toMatch(message)
    expect(error.status?.faults).toEqual([fault])

    device.repair()
    await printer.print(labels[0]!)
    expect(device.pagesPrinted).toBe(1)
  })

  it('tries to print on a low battery', async () => {
    const device = new VirtualPrinter()
    const connection = device.connect()
    // A status can mention the battery without being an error.
    const incoming = (async function* () {
      for await (const chunk of connection.incoming) {
        chunk[8]! |= 0x08
        yield chunk
      }
    })()
    const printer = await PTouchPrinter.open({ ...connection, incoming })
    await printer.print(labels[0]!)
    expect(printer.status.faults).toEqual(['low-battery'])
    expect(device.pagesPrinted).toBe(1)
  })

  // The two rules from the flow charts on pages 41 and 42 of Brother's manual.
  it.each([
    ['the label itself if it had started', true, 1],
    ['the label before if it had not', false, 0],
  ])('says to resume from %s', async (_, afterStart, resumeFrom) => {
    const { printer } = await setup({
      failPage: (index) => (index === 1 ? { fault: 'cover-open', afterStart } : undefined),
    })
    const error = await failure(printer.print(labels))
    expect(error.code).toBe('cover-open')
    expect(error.resumeFrom).toBe(resumeFrom)
  })

  it('finishes a batch after a fault', async () => {
    let broken = false
    const { device, printer } = await setup({
      failPage: (index) => {
        if (index !== 1 || broken) return undefined
        broken = true
        return { fault: 'cover-open' }
      },
    })
    const { resumeFrom } = await failure(printer.print(labels))
    device.repair()
    await printer.print(labels.slice(resumeFrom))
    expect(device.pieces.flatMap((p) => p.segments.flatMap((s) => s.label ?? []))).toEqual(labels)
  })

  it('stops waiting for a write when the printer reports a fault', async () => {
    const device = new VirtualPrinter()
    const connection = device.connect()
    let stuck = false
    const printer = await PTouchPrinter.open({
      ...connection,
      write: (data) => {
        if (!stuck || data.length < 1000) return connection.write(data)
        device.break('cutter-jam')
        return new Promise(() => {}) // the printer takes no more data
      },
    })
    stuck = true
    expect((await failure(printer.print(labels[0]!))).code).toBe('cutter-jam')
  })

  it.each([true, false])(
    'can stop anywhere in the raster data: the next job clears it (compress: %s)',
    async (compress) => {
      const [page] = encodePages([noise(400, 128)], { tape: tapeOfWidth(24), compress })
      // Longer than a line, so every place in one.
      for (let length = 4096; length < 4096 + 24; length++) {
        const { device, printer } = await setup()
        device.receive(encodeReset())
        device.receive(page!.subarray(0, length))
        await printer.print(labels[1]!)
        expect(printed(device), `after ${length} bytes`).toEqual([[null], [labels[1]]])
      }
    },
  )

  it('gives up when the printer never reports the end', async () => {
    const device = new VirtualPrinter()
    const printer = await PTouchPrinter.open(device.connect())
    vi.useFakeTimers()
    const job = failure(
      printer.print(labels[0]!, {
        onProgress: ({ state }) => {
          if (state === 'sending') vi.spyOn(device, 'receive').mockImplementation(() => {})
        },
      }),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await job).toMatchObject({ code: 'no-response', resumeFrom: 0 })
  })

  it.each([
    ['turned off', { 18: 0x04 }, 'turned-off'],
    ['opened', { 18: 0x05, 22: 0x01 }, 'cover-open'],
  ])('reports that the printer was %s', async (_, changes, code) => {
    const message = RECORDED_PRINT.reply.slice()
    for (const [offset, value] of Object.entries(changes)) message[Number(offset)] = value
    const device = new VirtualPrinter({ msPerLine: 1 })
    const connection = device.connect()
    let inject = false
    const incoming = (async function* () {
      for await (const chunk of connection.incoming) yield inject ? message : chunk
    })()
    const printer = await PTouchPrinter.open({ ...connection, incoming })
    const job = printer.print(labels[0]!, { onProgress: () => (inject = true) })
    expect((await failure(job)).code).toBe(code)
  })
})

describe('the end of the connection', () => {
  it('fails a running job and says so once', async () => {
    const onDisconnect = vi.fn()
    const { device, printer } = await setup({ msPerLine: 1 }, { onDisconnect })
    const job = printer.print(labels, {
      onProgress: ({ index, state }) => {
        if (index === 1 && state === 'printing') device.disconnect()
      },
    })
    expect(await failure(job)).toMatchObject({ code: 'disconnected', resumeFrom: 1 })
    expect(printer.closed).toBe(true)
    expect(onDisconnect).toHaveBeenCalledOnce()
    expect((await failure(printer.print(labels))).code).toBe('disconnected')
  })

  it('fails a running job when the program closes the connection', async () => {
    const onDisconnect = vi.fn()
    const { printer } = await setup({ msPerLine: 1 }, { onDisconnect })
    const job = failure(printer.print(labels))
    await new Promise((resolve) => setTimeout(resolve, 20))
    await printer.close()
    expect((await job).code).toBe('disconnected')
    expect(onDisconnect).not.toHaveBeenCalled()
  })

  it('says where to go on when the connection ends while a label is sent', async () => {
    const device = new VirtualPrinter()
    const connection = device.connect()
    let pages = 0
    const printer = await PTouchPrinter.open({
      ...connection,
      write: async (data) => {
        // The second label hangs on its way out.
        if (data.length > 200 && ++pages === 2) {
          device.disconnect()
          return new Promise(() => {})
        }
        return connection.write(data)
      },
    })
    const error = await failure(printer.print(labels))
    expect(error).toMatchObject({ code: 'disconnected', resumeFrom: 0 })
  })

  it('reports a write that fails', async () => {
    const connection = new VirtualPrinter().connect()
    let broken = false
    const printer = await PTouchPrinter.open({
      ...connection,
      write: async (data) => {
        if (broken) throw new Error('gone')
        await connection.write(data)
      },
    })
    broken = true
    const error = await failure(printer.print(labels[0]!))
    expect(error.code).toBe('disconnected')
    expect(error.cause).toEqual(new Error('gone'))
  })
})

it('shows all traffic to a log', async () => {
  const log: string[] = []
  const { printer } = await setup({}, { onData: (way, data) => log.push(`${way} ${data.length}`) })
  await printer.refreshStatus()
  expect(log).toEqual(['out 102', 'out 3', 'in 32', 'out 102', 'out 3', 'in 32'])
})
