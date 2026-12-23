import { dotsToMm } from '../src/index.ts'
import type { TapePiece } from '../src/virtual/index.ts'

const mm = (dots: number) => `${dotsToMm(dots).toFixed(1)} mm`

/** Shows printed pieces much larger than they really are, one below the other. */
export function closeUp(pieces: readonly TapePiece[], zoom: number): HTMLElement {
  const list = document.createElement('div')
  list.className = 'tape close-up'
  const printed = pieces.filter((piece) => piece.segments.some((segment) => segment.label))
  list.append(...printed.map((piece) => pieceView(piece, `${zoom} times larger`, zoom)))
  return list
}

/** Shows pieces of tape about as large as they really are. */
export function tapeView(pieces: readonly TapePiece[], held: TapePiece | undefined): HTMLElement {
  const list = document.createElement('div')
  list.className = 'tape'
  for (const piece of pieces) list.append(pieceView(piece, mm(piece.length)))
  if (held) {
    const figure = pieceView(held, 'still inside the printer')
    figure.classList.add('held')
    list.append(figure)
  }
  return list
}

function pieceView(piece: TapePiece, caption: string, zoom = 1): HTMLElement {
  const figure = document.createElement('figure')
  const canvas = document.createElement('canvas')
  // Two columns for every normal dot, so that high resolution fits too.
  canvas.width = piece.length * 2
  canvas.height = piece.tape.widthDots
  canvas.style.width = `${dotsToMm(piece.length) * zoom}mm`
  canvas.style.height = `${dotsToMm(piece.tape.widthDots) * zoom}mm`
  const context = canvas.getContext('2d')!
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  const top = (piece.tape.widthDots - piece.tape.printableDots) / 2
  let x = 0
  context.fillStyle = 'black'
  for (const { label, highResolution, gap, margin, length } of piece.segments) {
    if (label) {
      const columns = highResolution ? 1 : 2
      for (const [i, dot] of label.data.entries()) {
        if (!dot) continue
        const column = (x + gap + margin) * 2 + (i % label.width) * columns
        context.fillRect(column, top + Math.floor(i / label.width), columns, 1)
      }
    }
    x += length
  }
  const isBlank = piece.segments.every((segment) => !segment.label)
  const text = document.createElement('figcaption')
  text.textContent = isBlank ? `blank, ${caption}` : caption
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', `Expected piece of tape, ${text.textContent}`)
  figure.append(canvas, text)
  return figure
}
