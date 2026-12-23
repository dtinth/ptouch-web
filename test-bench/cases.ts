import type { PrintOptions, PTouchPrinter } from '../src/index.ts'
import { PTouchError } from '../src/index.ts'
import { encodeJob } from '../src/protocol/index.ts'
import { FRAME_COUNT, flipBookFrame, magicEye } from './art/bird.ts'
import { mazeLabels } from './art/maze.ts'
import {
  chart,
  compass,
  eyeTest,
  pennant,
  PENNANT_COUNT,
  piano,
  staircase,
  thai,
  twin,
  words,
} from './art/simple.ts'

export interface StepContext {
  printer: PTouchPrinter
  options: Pick<PrintOptions, 'onProgress' | 'signal' | 'cutOffset'>
  /** Sends a whole job as it is, without waiting between its labels. */
  sendAtOnce: (job: Uint8Array) => Promise<void>
  /** Kept between the steps of one case. */
  memory: { resumeFrom?: number }
}

export interface Step {
  button: string
  /** What to do or expect, if the picture doesn't say it all. */
  note?: string
  run: (context: StepContext) => Promise<void>
}

export interface TestCase {
  id: string
  title: string
  /** What this proves about the library, in one line. */
  proves: string
  /** What to look at on the real label. */
  checks: string[]
  /** Things to write down. */
  measurements?: string[]
  steps: Step[]
  /** Also shows the labels this many times larger, for details that are too small to see. */
  zoom?: number
  /** Shows a box for the cut offset, with this number in it. */
  cutOffset?: number
  /** Makes the simulated printer fail here, as the person is asked to do with the real one. */
  simulatedFailure?: { page: number }
}

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index))

export const CASES: TestCase[] = [
  {
    id: 'compass',
    title: 'Which way is up?',
    proves: 'Nothing is flipped, turned or cut off. Sent without compression.',
    checks: [
      'The text reads normally.',
      'The square is top left, the circle top right, the triangle bottom left, the plus bottom right.',
      'The thin frame is there on all four sides.',
    ],
    steps: [
      {
        button: 'Print the compass',
        run: ({ printer, options }) => printer.print(compass(), { ...options, compress: false }),
      },
    ],
  },
  {
    id: 'piano',
    title: 'The paper piano',
    proves: 'Lengths are true, in compressed data.',
    checks: [
      'The keys match a real piano or keyboard, key for key (23.5 mm each).',
      'The numbers along the bottom count raster lines: line 1000 is at 141 mm.',
    ],
    measurements: ['Real distance from 0 to the 160 mark, in mm'],
    steps: [
      {
        button: 'Print the piano',
        run: ({ printer, options }) => printer.print(piano(), options),
      },
    ],
  },
  {
    id: 'magic-eye',
    title: 'The magic eye',
    proves: 'The worst case for the compressor, where packing would make lines longer.',
    checks: [
      'Hold the label close, look through it into the distance, and move it away slowly. An animal floats up.',
      'There is no seam from top to bottom.',
    ],
    measurements: ['Which animal?'],
    steps: [
      {
        button: 'Print the magic eye',
        run: ({ printer, options }) => printer.print(magicEye(), options),
      },
    ],
  },
  {
    id: 'twins',
    title: 'The twins',
    proves: 'Compressed and plain data print the same picture. These are two separate jobs.',
    checks: [
      'Put one on top of the other against a bright light. They match everywhere.',
      'Both codes open the project page.',
    ],
    steps: [
      {
        button: 'Print the twins',
        run: async ({ printer, options }) => {
          await printer.print(twin(), { ...options, compress: true })
          await printer.print(twin(), { ...options, compress: false })
        },
      },
    ],
  },
  {
    id: 'thai',
    title: 'The Thai tongue twister',
    proves: 'Fine detail survives: loops, and vowels with tone marks above them.',
    checks: ['Every tone mark stays apart from the vowel under it, down to some size.'],
    measurements: ['Smallest readable line on the right, from 1 (largest) to 5'],
    steps: [
      {
        button: 'Print the tongue twister',
        run: ({ printer, options }) => printer.print(thai(), options),
      },
    ],
  },
  {
    id: 'maze',
    title: 'The maze across the cuts',
    proves: 'A batch is cut where one label ends and the next begins. No margins.',
    checks: [
      'Three pieces. Laid side by side, the walls meet.',
      'You can go from the gap at the top left to the gap at the bottom right.',
    ],
    steps: [
      {
        button: 'Print the maze',
        run: ({ printer, options }) => printer.print(mazeLabels(3), { ...options, margin: 0 }),
      },
    ],
  },
  {
    id: 'staircase',
    title: "The cutter's staircase",
    proves: 'How far off each cut is, to one dot (0.14 mm). No margins.',
    checks: [
      'At the right end of label 1 or 2, find the last bar that touches the cut edge. With a cut offset of 0, its number is the offset to use.',
      'With the right offset, only the bars at 0 touch the edges, and no label shows a part of another. Label 1 still starts with some blank tape.',
      'The cut can lean, so look at the middle of the tape.',
    ],
    cutOffset: 5,
    measurements: ['Label 1: left, right', 'Label 2: left, right', 'Label 3: left, right'],
    steps: [
      {
        button: 'Print the staircases',
        run: ({ printer, options }) =>
          printer.print(times(3, staircase), { ...options, margin: 0 }),
      },
    ],
  },
  {
    id: 'flip-book',
    title: 'The flip-book',
    proves: 'Eight labels in one job, each as short as the cutter allows, all cut evenly.',
    checks: [
      'Eight pieces of the same length.',
      'Stack them in order, hold the left edge and flick. The bird flies and the ground stays still.',
    ],
    measurements: ['Length of one piece, in mm'],
    steps: [
      {
        button: 'Print the flip-book',
        run: ({ printer, options }) => printer.print(times(FRAME_COUNT, flipBookFrame), options),
      },
    ],
  },
  {
    id: 'garland',
    title: 'The garland',
    proves: 'A batch can come out as one strip with a single cut at the end.',
    checks: [
      'Six flags on one strip.',
      'The rope has a gap of one dot at every join. The printer adds it.',
    ],
    steps: [
      {
        button: 'Print the garland',
        run: ({ printer, options }) =>
          printer.print(times(PENNANT_COUNT, pennant), { ...options, cut: 'end', margin: 0 }),
      },
    ],
  },
  {
    id: 'stowaway',
    title: 'The stowaway',
    proves: 'Chain printing keeps a label inside, and the next job starts without blank tape.',
    checks: [
      'After step 1, only “I got out” is out.',
      'Step 2 pushes “I hid inside” out first, with no blank piece before it.',
      'In step 3, “feed and cut” brings the last one out.',
    ],
    measurements: ['Pieces that came out in step 3'],
    steps: [
      {
        button: '① Hide a label',
        run: ({ printer, options }) =>
          printer.print([words('I got out'), words('I hid inside', 'You should not see me yet')], {
            ...options,
            chain: true,
          }),
      },
      {
        button: '② Push it out with a new job',
        run: ({ printer, options }) => printer.print(words('Out you go!'), options),
      },
      {
        button: '③ Hide one more, then feed and cut',
        run: async ({ printer, options }) => {
          await printer.print(words('Last one out', 'Pushed by feedAndCut()'), {
            ...options,
            chain: true,
          })
          await printer.feedAndCut()
        },
      },
    ],
  },
  {
    id: 'chart',
    title: 'The rhythm game',
    proves: 'A 20 cm label with 27 KB of plain data, the longest job here.',
    checks: [
      'Pull the tape along the desk and tap the notes in their eight lanes.',
      'No bar line is bent and no note is torn.',
    ],
    steps: [
      {
        button: 'Print the chart',
        run: ({ printer, options }) => printer.print(chart(), { ...options, compress: false }),
      },
    ],
  },
  {
    id: 'cliffhanger',
    title: 'The cliffhanger',
    proves: 'An open cover stops a batch with a clear error, and the batch can go on from there.',
    checks: ['The page says what went wrong.', 'After step 2 you have the whole story, in order.'],
    measurements: ['Parts printed twice or missing'],
    simulatedFailure: { page: 1 },
    steps: [
      {
        button: '① Start the story',
        note: 'When part 2 starts to come out, open the cover.',
        run: async ({ printer, options, memory }) => {
          try {
            await printer.print(story(), options)
          } catch (error) {
            if (error instanceof PTouchError) memory.resumeFrom = error.resumeFrom ?? 0
            throw error
          }
        },
      },
      {
        button: '② Finish the story',
        note: 'Close the cover first. If the printer still reports an error, press its power button once.',
        run: ({ printer, options, memory }) =>
          printer.print(story().slice(memory.resumeFrom ?? 0), options),
      },
    ],
  },
  {
    id: 'eye-test',
    title: 'The eye test',
    proves:
      'High resolution: twice the dots along the tape, for the same length. Two separate jobs.',
    checks: [
      'Both labels are equally long. If the hawk is twice as long, the printer ignored the setting.',
      'The spokes in the hawk’s eye are smoother.',
      'Stripes 3: the lines are thinner on the hawk.',
      'Stripes 4: solid on the mole. On the hawk they are lines, or at least lighter.',
    ],
    measurements: [
      'Length of the mole and the hawk, in mm',
      'What stripes 4 look like on the hawk',
    ],
    zoom: 3,
    steps: [
      {
        button: 'Print the mole and the hawk',
        run: async ({ printer, options }) => {
          await printer.print(eyeTest('MOLE 180', false), options)
          await printer.print(eyeTest('HAWK 360', true), { ...options, highResolution: true })
        },
      },
    ],
  },
  {
    id: 'impatient-garland',
    title: 'The impatient garland',
    proves:
      'An experiment: all six flags go out at once. The other prints wait after each label, as Brother asks.',
    checks: [
      'The gaps are the same as in print 9, so the waiting doesn’t cause them.',
      'The last flags may be garbled: the printer loses data that comes too early.',
      'The next print works as usual.',
    ],
    measurements: ['First garbled flag, if any'],
    steps: [
      {
        button: 'Print without waiting',
        run: async ({ printer, sendAtOnce }) => {
          await printer.refreshStatus()
          const flags = times(PENNANT_COUNT, (index) => pennant(index, 'NOWAIT'))
          try {
            await sendAtOnce(encodeJob(flags, { tape: printer.tape, cut: 'end', margin: 0 }))
          } finally {
            // Clears anything that is left, so that the next print starts clean.
            await printer.refreshStatus().catch(() => {})
          }
        },
      },
    ],
  },
]

const story = () => [
  words('1. “Whatever you do,', 'said the label printer,'),
  words('2. never open my cover', 'in the middle of a story.”'),
  words('3. So of course…', 'The end.'),
]
