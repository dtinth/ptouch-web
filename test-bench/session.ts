import { type PrinterConnection, PTouchError, PTouchPrinter } from '../src/index.ts'
import { type TapePiece, VirtualPrinter } from '../src/virtual/index.ts'
import type { StepContext, TestCase } from './cases.ts'
import { AtOnceSender } from './send-at-once.ts'

export interface Outcome {
  /** Pieces that come out in this step. */
  pieces: TapePiece[]
  /** Tape that stays inside. */
  held: TapePiece | undefined
  error: unknown
  violations: string[]
}

/** Follows a simulated printer and reports what each step adds. */
class Observer {
  readonly device: VirtualPrinter
  #pieces = 0
  #violations = 0

  constructor(device: VirtualPrinter) {
    this.device = device
  }

  take(error?: unknown): Outcome {
    const { device } = this
    const pieces = device.pieces.slice(this.#pieces)
    const violations = device.violations.slice(this.#violations)
    this.#pieces = device.pieces.length
    this.#violations = device.violations.length
    const segments = [...device.held]
    const length = segments.reduce((sum, segment) => sum + segment.length, 0)
    const held = segments.length > 0 ? { tape: device.tape!, segments, length } : undefined
    return { pieces, held, error, violations }
  }
}

/**
 * Runs a whole case on a simulated printer: this is the expected result of each step. That printer
 * cuts early by as much as the case corrects.
 */
export async function predict(
  testCase: TestCase,
  cutOffset = testCase.cutOffset ?? 0,
): Promise<Outcome[]> {
  let failed = false
  const device = new VirtualPrinter({
    cutsEarlyBy: cutOffset,
    failPage: (index) => {
      if (failed || index !== testCase.simulatedFailure?.page) return undefined
      failed = true
      return { fault: 'cover-open' }
    },
  })
  const observer = new Observer(device)
  const connection = device.connect()
  const sender = new AtOnceSender(connection, 20)
  const printer = await PTouchPrinter.open(connection, { onStatus: sender.onStatus })
  const sendAtOnce = (job: Uint8Array) => sender.send(job)
  const context: StepContext = { printer, sendAtOnce, options: { cutOffset }, memory: {} }
  const outcomes: Outcome[] = []
  for (const step of testCase.steps) {
    let error: unknown
    await step.run(context).catch((reason: unknown) => (error = reason))
    device.repair()
    outcomes.push(observer.take(error))
  }
  await printer.close()
  return outcomes
}

/**
 * Copies everything that is sent to the real printer into a simulated one. So the page can tell
 * whether the bytes that really went out draw the expected picture.
 */
export class Shadow {
  #observer = new Observer(new VirtualPrinter())
  /** Settles when the simulated printer has read everything so far. */
  readonly #settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

  watch(connection: PrinterConnection): PrinterConnection {
    return {
      get incoming() {
        return connection.incoming
      },
      ...(connection.noResponseHint ? { noResponseHint: connection.noResponseHint } : {}),
      close: () => connection.close(),
      write: async (data) => {
        await connection.write(data)
        this.#observer.device.receive(data)
      },
    }
  }

  /** Forgets everything. Call this before a case starts. */
  reset(cutOffset = 0): void {
    this.#observer = new Observer(new VirtualPrinter({ cutsEarlyBy: cutOffset }))
  }

  async take(): Promise<Outcome> {
    await this.#settled()
    return this.#observer.take()
  }
}

/** Whether two outcomes show the same tape. */
export function sameTape(a: Outcome, b: Outcome): boolean {
  const flat = ({ pieces, held }: Outcome) => JSON.stringify([pieces, held].map(describe))
  return flat(a) === flat(b)
}

function describe(value: unknown): unknown {
  if (value instanceof Uint8Array) return Array.from(value).join('')
  if (Array.isArray(value)) return value.map(describe)
  if (typeof value !== 'object' || value === null) return value
  return Object.entries(value).map(([key, each]) => [key, describe(each)])
}

export function errorText(error: unknown): string {
  if (error instanceof PTouchError) return `${error.message} (${error.code})`
  return error instanceof Error ? error.message : String(error)
}
