import { dotsToMm } from '../src/index.ts'
import type { TapePiece } from '../src/virtual/index.ts'

const mm = (dots: number) => `${dotsToMm(dots).toFixed(1)} mm`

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

function pieceView(piece: TapePiece, caption: string): HTMLElement {
  const figure = document.createElement('figure')
  const canvas = document.createElement('canvas')
  canvas.width = piece.length
  canvas.height = piece.tape.widthDots
  canvas.style.width = `${dotsToMm(piece.length)}mm`
  const context = canvas.getContext('2d')!
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  const top = (piece.tape.widthDots - piece.tape.printableDots) / 2
  let x = 0
  for (const { label, margin, length } of piece.segments) {
    if (label) {
      const image = context.createImageData(label.width, label.height)
      for (const [i, dot] of label.data.entries()) {
        image.data.set(dot ? [0, 0, 0, 255] : [255, 255, 255, 255], i * 4)
      }
      context.putImageData(image, x + margin, top)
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
