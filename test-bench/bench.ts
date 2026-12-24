import { PTouchPrinter, type PrinterConnection } from '../src/index.ts'
import { isSerialSupported, requestSerialConnection } from '../src/io/web-serial.ts'
import { isUsbSupported, requestUsbConnection } from '../src/io/web-usb.ts'
import { MAX_CUT_OFFSET } from '../src/protocol/index.ts'
import { VirtualPrinter } from '../src/virtual/index.ts'
import { CASES, type StepContext, type TestCase } from './cases.ts'
import { Log, statusSummary } from './log.ts'
import { emptyResult, loadResults, type Result, saveResults } from './results.ts'
import { AtOnceSender } from './send-at-once.ts'
import { errorText, type Outcome, predict, sameTape, Shadow } from './session.ts'
import { closeUp, tapeView } from './tape-view.ts'

const PAGE = `
  <header>
    <h1>ptouch-web test bench</h1>
    <p>Print each label and compare it with its picture. The pictures come from a simulated printer that reads the same bytes. Load 24 mm tape.</p>
    <p><a href="./playground/">Print your own images in the playground</a></p>
  </header>
  <section class="connect">
    <div class="buttons">
      <button data-connect="bluetooth">Connect over Bluetooth</button>
      <button data-connect="usb">Connect over USB</button>
      <button data-connect="simulated" class="quiet">Try without a printer</button>
      <button data-disconnect class="quiet" hidden>Disconnect</button>
    </div>
    <p class="message" role="status"></p>
    <dl class="status"></dl>
  </section>
  <ol class="cases"></ol>
  <section class="report">
    <h2>Report</h2>
    <div class="buttons">
      <button data-copy>Copy the report</button>
      <button data-clear class="quiet">Clear all results</button>
    </div>
    <details><summary>Log</summary><pre></pre></details>
  </section>
`

type ConnectionKind = 'bluetooth' | 'usb' | 'simulated'

const KIND_NAMES: Record<ConnectionKind, string> = {
  bluetooth: 'Bluetooth',
  usb: 'USB',
  simulated: 'simulated',
}

/** Fills `root` with the test bench. */
export async function startBench(root: HTMLElement): Promise<void> {
  root.innerHTML = PAGE
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const results = loadResults()
  const shadow = new Shadow()
  const log = new Log((line) => $('pre').append(`${line}\n`))
  let printer: PTouchPrinter | undefined
  let sender: AtOnceSender | undefined
  let kind: ConnectionKind | undefined
  let busy = false

  const say = (text: string, bad = false) => {
    const message = $('.message')
    message.textContent = text
    message.classList.toggle('bad', bad)
    if (text) log.add(text)
  }

  const refresh = () => {
    const connected = printer !== undefined && !printer.closed
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
      const wanted = button.dataset['connect'] as ConnectionKind
      const missing =
        (wanted === 'bluetooth' && !isSerialSupported()) || (wanted === 'usb' && !isUsbSupported())
      button.hidden = connected
      button.disabled = busy || missing
    }
    $('[data-disconnect]').hidden = !connected
    $<HTMLButtonElement>('[data-disconnect]').disabled = busy
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-step]')) {
      button.disabled = busy || !connected
    }
  }

  // Without a printer nobody can open the cover, so the simulated one does it by itself.
  let failNext: number | undefined
  const simulated = new VirtualPrinter({
    msPerLine: 1,
    failPage: (index) => {
      if (index !== failNext) return undefined
      failNext = undefined
      return { fault: 'cover-open' }
    },
  })
  const connections: Record<ConnectionKind, () => Promise<PrinterConnection>> = {
    bluetooth: requestSerialConnection,
    usb: requestUsbConnection,
    simulated: async () => simulated.connect(),
  }

  const showStatus = () => {
    if (!printer) return
    const shown = statusSummary(printer.status).filter(([name]) => name !== 'Raw status')
    const rows = shown.flatMap(([name, value]) => {
      const [term, detail] = [document.createElement('dt'), document.createElement('dd')]
      term.textContent = name
      detail.textContent = value
      return [term, detail]
    })
    $('.status').replaceChildren(...rows)
  }

  const connect = async (wanted: ConnectionKind) => {
    busy = true
    refresh()
    try {
      const connection = shadow.watch(await connections[wanted]())
      sender = new AtOnceSender(connection)
      const { onStatus } = sender
      say('Waiting for the printer to answer…')
      printer = await PTouchPrinter.open(connection, {
        onData: (direction, data) => log.data(direction, data),
        onStatus: (status) => {
          log.status(status)
          onStatus(status)
        },
        onDisconnect: (error) => {
          say(errorText(error), true)
          refresh()
        },
      })
      kind = wanted
      showStatus()
      say(`Connected (${KIND_NAMES[wanted]}).`)
    } catch (error) {
      const picked = !(error instanceof DOMException && error.name === 'NotFoundError')
      say(picked ? errorText(error) : 'No printer was picked.', true)
    } finally {
      busy = false
      refresh()
    }
  }

  const addCase = async (testCase: TestCase) => {
    const result = (results[testCase.id] ??= emptyResult())
    const cutOffset = () => result.cutOffset ?? testCase.cutOffset ?? 0
    let expected = await predict(testCase, cutOffset())
    const view = caseView(testCase, expected, result, () => saveResults(results))
    view.offsetInput?.addEventListener('change', async () => {
      const { valueAsNumber, validity } = view.offsetInput!
      if (validity.valid && !Number.isNaN(valueAsNumber)) result.cutOffset = valueAsNumber
      view.offsetInput!.value = String(cutOffset())
      saveResults(results)
      expected = await predict(testCase, cutOffset())
      view.showExpected(expected)
    })
    let context: Pick<StepContext, 'memory'> = { memory: {} }
    for (const [index, button] of view.stepButtons.entries()) {
      button.addEventListener('click', async () => {
        const step = testCase.steps[index]!
        const setting = testCase.cutOffset === undefined ? '' : `, cut offset ${cutOffset()}`
        const label = `${testCase.title} › ${step.button}${setting}`
        if (index === 0) {
          shadow.reset(cutOffset())
          context = { memory: {} }
        }
        failNext = index === 0 ? testCase.simulatedFailure?.page : undefined
        simulated.repair()
        busy = true
        refresh()
        view.progress.textContent = 'Starting…'
        log.add(`■ ${label}`)
        const started = performance.now()
        let failure: unknown
        try {
          await step.run({
            printer: printer!,
            sendAtOnce: (job) => {
              log.data('out', job)
              return sender!.send(job)
            },
            ...context,
            options: {
              cutOffset: cutOffset(),
              onProgress: ({ index: at, total, state }) => {
                view.progress.textContent = `Label ${at + 1} of ${total}: ${state}`
              },
            },
          })
        } catch (error) {
          failure = error
        }
        const seconds = ((performance.now() - started) / 1000).toFixed(1)
        const actual = await shadow.take()
        const wantsFailure = testCase.simulatedFailure !== undefined && index === 0
        // What goes out around a failure depends on when it happens, so there is nothing to compare.
        const bytes =
          failure || testCase.simulatedFailure
            ? ''
            : sameTape(actual, expected[index]!) &&
                String(actual.violations) === String(expected[index]!.violations)
              ? ' The bytes that went out draw exactly this picture.'
              : ' ⚠ The bytes that went out draw something else. Please copy the report.'
        const text = failure
          ? errorText(failure)
          : wantsFailure
            ? `Printed everything in ${seconds} s, without an error. Try again and open the cover sooner.`
            : `Printed in ${seconds} s.${bytes}`
        view.progress.textContent = text
        view.progress.classList.toggle('bad', failure !== undefined && !wantsFailure)
        log.add(text)
        for (const violation of actual.violations) log.add(`⚠ ${violation}`)
        result.runs.push(`${step.button} (${KIND_NAMES[kind!]}${setting}): ${text}`)
        saveResults(results)
        busy = false
        showStatus()
        refresh()
      })
    }
    $('.cases').append(view.element)
  }

  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-connect]')) {
    button.addEventListener('click', () => connect(button.dataset['connect'] as ConnectionKind))
  }
  $('[data-disconnect]').addEventListener('click', async () => {
    await printer?.close()
    say('Disconnected.')
    refresh()
  })
  $('[data-copy]').addEventListener('click', async () => {
    const text = report(results, printer, kind, log)
    const button = $('[data-copy]')
    try {
      await navigator.clipboard.writeText(text)
      button.textContent = 'Copied'
    } catch {
      $('pre').textContent = text
      $<HTMLDetailsElement>('details').open = true
      button.textContent = 'Copy it from the log below'
    }
  })
  $('[data-clear]').addEventListener('click', () => {
    saveResults({})
    location.reload()
  })

  log.add(navigator.userAgent)
  await document.fonts.ready
  for (const testCase of CASES) await addCase(testCase)
  // The browser looked for the case in the address before it was there.
  document.getElementById(location.hash.slice(1))?.scrollIntoView()
  if (!isSerialSupported() && !isUsbSupported()) {
    say('This browser can’t reach a printer. Use Chrome or Edge on a computer.', true)
  }
  refresh()
}

interface CaseView {
  element: HTMLElement
  stepButtons: HTMLButtonElement[]
  progress: HTMLElement
  offsetInput: HTMLInputElement | undefined
  showExpected: (expected: Outcome[]) => void
}

function caseView(
  testCase: TestCase,
  expected: Outcome[],
  result: Result,
  save: () => void,
): CaseView {
  const element = document.createElement('li')
  element.id = testCase.id
  element.append(el('h2', testCase.title), el('p', testCase.proves, 'proves'))

  const pictures = testCase.steps.map(() => el('div', '', 'pictures'))
  const showExpected = (outcomes: Outcome[]) => {
    for (const [index, { pieces, held, error }] of outcomes.entries()) {
      const views: HTMLElement[] = [tapeView(pieces, held)]
      if (error) views.unshift(el('p', `Expected message: ${errorText(error)}`, 'note'))
      if (testCase.zoom) views.push(closeUp(pieces, testCase.zoom))
      pictures[index]!.replaceChildren(...views)
    }
  }
  showExpected(expected)

  let offsetInput: HTMLInputElement | undefined
  if (testCase.cutOffset !== undefined) {
    offsetInput = el('input')
    offsetInput.type = 'number'
    offsetInput.min = String(-MAX_CUT_OFFSET)
    offsetInput.max = String(MAX_CUT_OFFSET)
    offsetInput.value = String(result.cutOffset ?? testCase.cutOffset)
    const label = el('label', 'Cut offset, in dots', 'offset field')
    label.append(offsetInput)
    element.append(label)
  }

  const stepButtons = testCase.steps.map((step, index) => {
    const button = el('button', step.button)
    button.dataset['step'] = String(index)
    const row = el('div', '', 'step')
    row.append(button)
    if (step.note) row.append(el('p', step.note, 'note'))
    row.append(pictures[index]!)
    element.append(row)
    return button
  })
  const progress = el('p', '', 'progress')
  progress.setAttribute('role', 'status')

  const checks = el('ul')
  checks.append(...testCase.checks.map((check) => el('li', check)))

  const form = el('div', '', 'result')
  for (const verdict of ['pass', 'fail'] as const) {
    const input = el('input')
    input.type = 'radio'
    input.name = testCase.id
    input.checked = result.verdict === verdict
    input.addEventListener('change', () => {
      result.verdict = verdict
      save()
    })
    const label = el('label', '', verdict)
    label.append(input, verdict === 'pass' ? 'Pass' : 'Fail')
    form.append(label)
  }
  const field = (name: string, value: string, set: (value: string) => void) => {
    const label = el('label', name, 'field')
    const input = el('input')
    input.value = value
    input.addEventListener('input', () => {
      set(input.value)
      save()
    })
    label.append(input)
    form.append(label)
  }
  for (const name of testCase.measurements ?? []) {
    field(name, result.measurements[name] ?? '', (value) => (result.measurements[name] = value))
  }
  field('Note', result.note, (value) => (result.note = value))

  element.append(progress, checks, form)
  return { element, stepButtons, progress, offsetInput, showExpected }
}

function report(
  results: Record<string, Result>,
  printer: PTouchPrinter | undefined,
  kind: ConnectionKind | undefined,
  log: Log,
): string {
  const lines = ['# ptouch-web test report', '', navigator.userAgent, '']
  if (printer && kind) {
    lines.push(`- Connection: ${KIND_NAMES[kind]}`)
    for (const [name, value] of statusSummary(printer.status)) lines.push(`- ${name}: ${value}`)
    lines.push('')
  }
  for (const { id, title } of CASES) {
    const result = results[id]
    if (!result || (!result.verdict && !result.note && result.runs.length === 0)) continue
    lines.push(`## ${title}: ${result.verdict || 'no verdict'}`, '')
    for (const run of result.runs) lines.push(`- ${run}`)
    for (const [name, value] of Object.entries(result.measurements)) {
      if (value) lines.push(`- ${name}: ${value}`)
    }
    if (result.note) lines.push(`- Note: ${result.note}`)
    lines.push('')
  }
  lines.push('## Log', '', '```', ...log.lines, '```')
  return lines.join('\n')
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  className = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  if (text) element.textContent = text
  if (className) element.className = className
  return element
}
