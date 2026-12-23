import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { PTouchPrinter } from '../../src/index.ts'
import { encodeJob, packBits, rasterLines, tapeOfWidth } from '../../src/protocol/index.ts'
import { VirtualPrinter, type VirtualPrinterOptions } from '../../src/virtual/index.ts'
import { magicEye } from '../../test-bench/art/bird.ts'
import { makeMaze } from '../../test-bench/art/maze.ts'
import { pennant, piano } from '../../test-bench/art/simple.ts'
import { startBench } from '../../test-bench/bench.ts'
import { CASES } from '../../test-bench/cases.ts'
import { AtOnceSender } from '../../test-bench/send-at-once.ts'
import { predict } from '../../test-bench/session.ts'

/** Pieces that each step cuts off. The first job of each case starts with a blank one. */
const PIECES: Record<string, number[]> = {
  compass: [2],
  piano: [2],
  'magic-eye': [2],
  twins: [4],
  thai: [2],
  maze: [4],
  staircase: [4],
  'flip-book': [9],
  garland: [1],
  stowaway: [2, 2, 2],
  chart: [2],
  cliffhanger: [1, 3],
  'eye-test': [4],
  'impatient-garland': [1],
}

describe('the expected pictures', () => {
  it.each(CASES.map((testCase) => [testCase.id, testCase] as const))(
    "%s follows Brother's manual",
    async (id, testCase) => {
      const outcomes = await predict(testCase)
      const early = 'A page was sent while the printer was printing'
      expect(outcomes.flatMap((outcome) => outcome.violations)).toEqual(
        id === 'impatient-garland' ? Array.from({ length: 5 }, () => early) : [],
      )
      expect(outcomes.map((outcome) => outcome.pieces.length)).toEqual(PIECES[id])
      const errors = outcomes.map((outcome) => outcome.error)
      if (id === 'cliffhanger') {
        expect(errors).toMatchObject([{ code: 'cover-open', resumeFrom: 1 }, undefined])
      } else {
        expect(errors).toEqual(errors.map(() => undefined))
      }
    },
  )

  it('shows whole staircases when the cut offset is right', async () => {
    const staircase = CASES.find(({ id }) => id === 'staircase')!
    const [{ pieces } = { pieces: [] }] = await predict(staircase, 5)
    // The first label starts later, because the tape before it is cut early too.
    expect(pieces.map((piece) => piece.length)).toEqual([169, 265, 261, 261])
  })

  it('hides something in the magic eye that packing makes longer', () => {
    const lines = rasterLines(magicEye(), tapeOfWidth(24)!).map(packBits)
    const longest = lines.filter((line) => line.length === 17)
    expect(longest.length / lines.length).toBeGreaterThan(0.9)
  })

  it('spaces the black piano keys like a real piano: 12 equal notes to an octave', () => {
    const { width, data } = piano()
    const row = [...data.subarray(60 * width, 61 * width)].join('')
    // The lines between white keys are only two dots wide.
    const keys = [...row.matchAll(/1{20,}/g)].map(({ index, 0: { length } }) => [index, length])
    const note = 164.5 / 12 / (25.4 / 180) // an octave is 164.5 mm
    expect(keys).toHaveLength(5)
    for (const [i, position] of [1, 3, 6, 8, 10].entries()) {
      expect(Math.abs(keys[i]![0]! - position * note)).toBeLessThan(2)
      expect(Math.abs(keys[i]![1]! - note)).toBeLessThan(3)
    }
  })

  it('makes both labels of the eye test equally long, with details only in high resolution', async () => {
    const [outcome] = await predict(CASES.find(({ id }) => id === 'eye-test')!)
    const [mole, hawk] = [outcome!.pieces[1]!, outcome!.pieces[3]!]
    expect(mole.length).toBe(hawk.length)
    const row = ({ segments }: typeof mole, from: number, to: number) => {
      const { width, data } = segments[0]!.label!
      const start = 70 * width
      return [...data.subarray(start + from * (width / 360), start + to * (width / 360))].join('')
    }
    expect(row(mole, 317, 357)).toBe('1'.repeat(40)) // stripes 4
    expect(row(hawk, 317, 357)).toBe('10'.repeat(40))
  })

  it('has one way through the maze', () => {
    const rows = 8
    const { columns, right, down } = makeMaze(45, 2026)
    const passages = [...right, ...down].filter(Boolean).length
    expect(passages).toBe(columns * rows - 1) // a tree, if everything is reachable
    const seen = new Set([0])
    for (const cell of seen) {
      if (down[cell]) seen.add(cell + 1)
      if (right[cell]) seen.add(cell + rows)
      if (down[cell - 1]) seen.add(cell - 1)
      if (right[cell - rows]) seen.add(cell - rows)
    }
    expect(seen.size).toBe(columns * rows)
  })
})

describe('AtOnceSender', () => {
  const flags = Array.from({ length: 3 }, (_, index) => pennant(index))
  const job = encodeJob(flags, { tape: tapeOfWidth(24), cut: 'end', margin: 0 })

  async function setup(options: VirtualPrinterOptions = {}) {
    const device = new VirtualPrinter(options)
    const connection = device.connect()
    const sender = new AtOnceSender(connection, 20)
    const printer = await PTouchPrinter.open(connection, { onStatus: sender.onStatus })
    return { device, connection, sender, printer }
  }

  it('waits until the last label is printed', async () => {
    const { device, sender } = await setup({ msPerLine: 0.2 })
    await sender.send(job)
    expect(device.pagesPrinted).toBe(3)
    expect(device.pieces[0]!.segments.slice(1).map((segment) => segment.label)).toEqual(flags)
  })

  it('reports a printer that objects, which can then print as usual', async () => {
    const failPage = (index: number) => (index === 1 ? { fault: 'cover-open' as const } : undefined)
    const { device, sender, printer } = await setup({ failPage })
    await expect(sender.send(job)).rejects.toMatchObject({ code: 'cover-open' })
    expect(device.pagesPrinted).toBe(1)
    device.repair()
    await printer.print(flags[0]!)
    expect(device.pagesPrinted).toBe(2)
  })

  it('gives up on a printer that takes nothing more', async () => {
    const { connection, sender } = await setup()
    vi.spyOn(connection, 'write').mockReturnValue(new Promise(() => {}))
    vi.useFakeTimers()
    const failure = expect(sender.send(job)).rejects.toMatchObject({ code: 'no-response' })
    await vi.advanceTimersByTimeAsync(60_000)
    await failure
    vi.useRealTimers()
  })
})

describe('the page', () => {
  let root: HTMLElement

  beforeEach(async () => {
    localStorage.clear()
    root = document.createElement('div')
    document.body.append(root)
    await startBench(root)
  })
  afterEach(() => root.remove())

  const button = (selector: string) => root.querySelector<HTMLButtonElement>(selector)!

  async function run(id: string, step = 0): Promise<string> {
    const target = button(`#${id} [data-step="${step}"]`)
    await vi.waitFor(() => expect(target.disabled).toBe(false))
    target.click()
    expect(target.disabled).toBe(true)
    await vi.waitFor(() => expect(target.disabled).toBe(false), 10_000)
    return root.querySelector(`#${id} .progress`)!.textContent
  }

  it('lets nobody print before a printer is connected', () => {
    const steps = [...root.querySelectorAll<HTMLButtonElement>('[data-step]')]
    expect(steps.length).toBeGreaterThan(CASES.length)
    expect(steps.every((step) => step.disabled)).toBe(true)
  })

  it('compares what it sent with the picture', async () => {
    button('[data-connect="simulated"]').click()
    expect(await run('compass')).toMatch(/draw exactly this picture/)
    expect(await run('stowaway', 0)).toMatch(/draw exactly this picture/)
    expect(await run('stowaway', 1)).toMatch(/draw exactly this picture/)
  })

  it('sends the impatient garland without waiting, and prints as usual after it', async () => {
    button('[data-connect="simulated"]').click()
    expect(await run('impatient-garland')).toMatch(/draw exactly this picture/)
    expect(await run('compass')).toMatch(/draw exactly this picture/)
  }, 15_000)

  it('stops the cliffhanger and finishes it', async () => {
    button('[data-connect="simulated"]').click()
    expect(await run('cliffhanger', 0)).toBe('The cover is open. (cover-open)')
    expect(await run('cliffhanger', 1)).toMatch(/^Printed in [\d.]+ s\.$/)
  })

  it('keeps the results after a reload', async () => {
    button('#piano input[type=radio]').click()
    const note = root.querySelectorAll<HTMLInputElement>('#piano input:not([type=radio])')[0]!
    note.value = '160.5'
    note.dispatchEvent(new Event('input'))
    await startBench(root) // what a reload does
    expect(root.querySelector<HTMLInputElement>('#piano input[type=radio]')!.checked).toBe(true)
    const restored = root.querySelector<HTMLInputElement>('#piano input:not([type=radio])')!
    expect(restored.value).toBe('160.5')
  })

  it('prints the staircase with the cut offset from its box', async () => {
    const input = () => root.querySelector<HTMLInputElement>('#staircase .offset input')!
    const lengths = () =>
      [...root.querySelectorAll('#staircase figcaption')].map((each) => each.textContent)
    expect(input().value).toBe('5')
    const before = lengths()
    input().value = '4'
    input().dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(lengths()).not.toEqual(before))

    button('[data-connect="simulated"]').click()
    expect(await run('staircase')).toMatch(/draw exactly this picture/)
    expect(root.querySelector('pre')!.textContent).toContain('Print the staircases, cut offset 4')

    await startBench(root) // what a reload does
    expect(input().value).toBe('4')
    input().value = '99'
    input().dispatchEvent(new Event('change'))
    expect(input().value).toBe('4')
  })

  it('puts everything into the report', async () => {
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    button('[data-connect="simulated"]').click()
    await run('compass')
    button('#compass input[type=radio]').click()
    button('[data-copy]').click()
    const text = writeText.mock.calls[0]![0]
    expect(text).toContain('## Which way is up?: pass')
    expect(text).toContain('- Connection: simulated')
    expect(text).toContain('- Model: PT-P710BT')
  })
})
