import qrcode from 'qrcode-generator'
import { type Bitmap, mmToDots } from '../../src/index.ts'
import { HEIGHT, paint, random, THAI, write } from './paint.ts'

/** Four different corners inside a frame one dot thick, so that any flip or lost edge shows. */
export function compass(): Bitmap {
  return paint(420, (c) => {
    c.fillRect(0, 0, 420, 1)
    c.fillRect(0, HEIGHT - 1, 420, 1)
    c.fillRect(0, 0, 1, HEIGHT)
    c.fillRect(419, 0, 1, HEIGHT)
    c.fillRect(8, 8, 28, 28) // top left: square
    c.beginPath()
    c.arc(398, 22, 14, 0, Math.PI * 2) // top right: circle
    c.fill()
    c.beginPath()
    c.moveTo(22, 92)
    c.lineTo(8, 120)
    c.lineTo(36, 120) // bottom left: triangle
    c.fill()
    c.fillRect(384, 103, 28, 6) // bottom right: plus
    c.fillRect(395, 92, 6, 28)
    c.textAlign = 'center'
    write(c, '↑ THIS WAY UP ↑', 210, 40, 34, { maxWidth: 320 })
    write(c, '← I came out first', 210, 86, 26, { maxWidth: 320 })
  })
}

/** One octave of a piano at its real size, with a ruler and raster line numbers. */
export function piano(): Bitmap {
  const keyWidth = mmToDots(235) / 10 // white keys are 23.5 mm apart
  const width = Math.ceil(keyWidth * 7) + 1
  return paint(width, (c) => {
    c.textAlign = 'center'
    for (let mm = 0; mmToDots(mm) < width; mm++) {
      const size = mm % 10 === 0 ? 14 : mm % 5 === 0 ? 10 : 6
      c.fillRect(mmToDots(mm), 0, mm % 10 === 0 ? 2 : 1, size)
      if (mm % 10 === 0 && mm > 0) write(c, String(mm), mmToDots(mm), 22, 13)
    }
    c.fillRect(0, 32, width, 2)
    c.fillRect(0, 110, width, 2)
    for (let key = 0; key <= 7; key++) c.fillRect(Math.round(key * keyWidth), 32, 2, 80)
    // At the back of the keys, the 12 notes of an octave are equally wide.
    const noteWidth = (keyWidth * 7) / 12
    for (const note of [1, 3, 6, 8, 10]) {
      c.fillRect(Math.round(note * noteWidth), 32, Math.round(noteWidth), 44)
    }
    for (const [key, name] of Array.from('CDEFGAB').entries()) {
      write(c, name, Math.round((key + 0.5) * keyWidth), 94, 22)
    }
    for (let line = 100; line < width; line += 100) {
      c.fillRect(line, 113, 1, 4)
      write(c, `line ${line}`, line, 122, 9)
    }
  })
}

/** The same label is sent twice, so it can't say which twin it is. */
export function twin(): Bitmap {
  const code = qrcode(0, 'M')
  code.addData('https://github.com/dtinth/ptouch-web')
  code.make()
  const size = code.getModuleCount()
  const scale = Math.floor(HEIGHT / (size + 4))
  const top = Math.floor((HEIGHT - size * scale) / 2)
  return paint(400, (c) => {
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        if (code.isDark(row, column)) {
          c.fillRect(16 + column * scale, top + row * scale, scale, scale)
        }
      }
    }
    write(c, 'I have a twin.', 144, 38, 32, { maxWidth: 240 })
    write(c, 'Hold us against the light.', 144, 74, 20, { maxWidth: 240 })
    write(c, 'Scan us both.', 144, 100, 20, { maxWidth: 240 })
  })
}

/** Vowels and tone marks in stacks, down to a size where they may fall apart. */
export function thai(): Bitmap {
  return paint(800, (c) => {
    const options = { family: THAI, weight: 400 }
    write(c, 'ยักษ์ใหญ่ไล่ยักษ์เล็ก', 12, 46, 62, { ...options, maxWidth: 480 })
    write(c, 'ญี่ปุ่น กุ้ง ปลาทู ผู้รู้ ก๊วยเตี๋ยว ฎีกา', 12, 104, 30, {
      ...options,
      maxWidth: 480,
    })
    const line = 'น้ำแข็งเปล่าที่นี่ชื่นใจ'
    write(c, line, 520, 20, 28, { ...options, maxWidth: 270 })
    write(c, line, 520, 52, 22, options)
    write(c, line, 520, 80, 17, options)
    write(c, line, 520, 102, 13, options)
    write(c, line, 520, 120, 10, options)
  })
}

/**
 * The bars start one dot further from the end each time, eight dots apart. So a cut that is one dot
 * off moves the first bar that touches the edge by more than a millimetre.
 */
export function staircase(index: number): Bitmap {
  const width = 260
  return paint(width, (c) => {
    for (let step = 0; step < 16; step++) {
      const y = step * 8
      c.fillRect(step, y, 34 - step, 6)
      c.fillRect(width - 34, y, 34 - step, 6)
      if (step % 2 === 0) {
        c.textAlign = 'left'
        write(c, String(step), 38, y + 4, 13)
        c.textAlign = 'right'
        write(c, String(step), width - 38, y + 4, 13)
      }
    }
    c.textAlign = 'center'
    write(c, `CUT ${index + 1}`, width / 2, 64, 34)
  })
}

const PENNANTS = 'PTOUCH'
export const PENNANT_COUNT = PENNANTS.length

/** One flag of a garland. The rope runs from edge to edge. */
export function pennant(index: number): Bitmap {
  return paint(180, (c) => {
    c.fillRect(0, 6, 180, 5)
    c.beginPath()
    c.moveTo(14, 10)
    c.lineTo(166, 10)
    c.lineTo(90, 126)
    c.closePath()
    if (index % 2 === 0) c.fill()
    else {
      c.lineWidth = 5
      c.stroke()
    }
    c.fillStyle = index % 2 === 0 ? 'white' : 'black'
    c.textAlign = 'center'
    write(c, PENNANTS[index]!, 90, 52, 64)
  })
}

/** Large words, for labels whose text is the point. */
export function words(text: string, note = ''): Bitmap {
  return paint(440, (c) => {
    c.textAlign = 'center'
    write(c, text, 220, note ? 50 : 64, 58, { maxWidth: 410 })
    if (note) write(c, note, 220, 102, 24, { maxWidth: 410, weight: 400 })
  })
}

/** A made-up rhythm game chart: eight lanes of 16 dots fill the head exactly. */
export function chart(): Bitmap {
  const measure = 160
  const measures = 9
  const next = random(7)
  return paint(measure * measures, (c) => {
    for (let lane = 1; lane < 8; lane++) {
      for (let x = 0; x < measure * measures; x += 6) c.fillRect(x, lane * 16, 2, 1)
    }
    for (let bar = 0; bar < measures; bar++) {
      const start = bar * measure
      c.fillRect(start, 0, 3, HEIGHT)
      if (bar === 0) {
        write(c, 'READY?', 12, 40, 34, { maxWidth: 140 })
        write(c, 'tap →', 12, 88, 28, { maxWidth: 140 })
        continue
      }
      for (let beat = 0; beat < 8; beat++) {
        const x = start + 8 + beat * 19
        const lane = Math.floor(next() * 8)
        const held = next() < 0.12
        c.fillRect(x, lane * 16 + 2, held ? 60 : 9, 13)
        if (next() < 0.3) c.fillRect(x, ((lane + 3) % 8) * 16 + 2, 9, 13)
      }
    }
  })
}
