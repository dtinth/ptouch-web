export interface Example {
  id: string
  title: string
  code: string
}

const OPEN = `// connect() gives the printer that this page uses. In your own app,
// use requestSerialConnection() from 'ptouch-web/web-serial'.
const printer = await PTouchPrinter.open(await connect())
`

const TEXT_LABEL = `function textLabel(text, font) {
  // A label is as tall as the print area of the tape.
  const height = printer.tape.printableDots
  const measure = new OffscreenCanvas(1, 1).getContext('2d')
  measure.font = font
  const width = Math.ceil(measure.measureText(text).width)

  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  context.font = font
  context.textBaseline = 'middle'
  context.fillText(text, 0, height / 2)
  const image = context.getImageData(0, 0, width, height)
  return bitmapFromImageData(image)
}
`

/** Prints the image that was chosen on the page. */
export const IMAGE_EXAMPLE: Example = {
  id: 'image',
  title: 'Your image',
  code: `import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { connect, getImage } from 'playground'

${OPEN}
const image = await getImage() // In your app: createImageBitmap(file)
const height = printer.tape.printableDots

// An image that fits prints as it is: one pixel is one dot. A taller
// one counts as 360 dots per inch. Across the tape the printer has only
// 180, so squish the height to half. If that is still too tall, make
// the whole image smaller.
const highResolution = image.height > height
const squished = highResolution ? image.height / 2 : image.height
const scale = Math.min(1, height / squished)
const drawnHeight = Math.max(1, Math.round(squished * scale))
const width = Math.max(1, Math.round(image.width * scale))
console.log(
  \`\${image.width} × \${image.height} pixels, printed as\`,
  \`\${width} × \${drawnHeight} dots\`,
  highResolution ? 'in high resolution' : '',
)

const canvas = new OffscreenCanvas(width, height)
const context = canvas.getContext('2d')
context.imageSmoothingQuality = 'high'
const top = Math.floor((height - drawnHeight) / 2) // in the middle
context.drawImage(image, 0, top, width, drawnHeight)

// What is darker than the threshold prints. It goes from 0 to 255.
const pixels = context.getImageData(0, 0, width, height)
const label = bitmapFromImageData(pixels, { threshold: 128 })
await printer.print(label, { highResolution })
await printer.close()
`,
}

export const EXAMPLES: readonly Example[] = [
  IMAGE_EXAMPLE,
  {
    id: 'hello',
    title: 'Hello',
    code: `import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'

${OPEN}
const size = printer.tape.printableDots * 0.7
await printer.print(textLabel('Hello, tape!', \`bold \${size}px sans-serif\`))
await printer.close()

${TEXT_LABEL}`,
  },
  {
    id: 'thai',
    title: 'Thai text',
    code: `import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'

${OPEN}
// Vowels and tone marks need room above and below.
const size = printer.tape.printableDots * 0.55
const font = \`\${size}px Thonburi, 'Noto Sans Thai Looped', sans-serif\`
await printer.print(textLabel('ที่นี่มีปั๊มน้ำ', font))
await printer.close()

${TEXT_LABEL}`,
  },
  {
    id: 'picture',
    title: 'A picture with shades',
    code: `import { PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'

${OPEN}
const height = printer.tape.printableDots
const width = height * 3

// The tape has no gray, so let black dots stand for it. What a dot is
// off by goes to the dots around it (Floyd and Steinberg's method).
const gray = new Float32Array(width * height)
for (let i = 0; i < gray.length; i++) {
  gray[i] = shade((i % width) / height, Math.floor(i / width) / height)
}
const data = new Uint8Array(width * height)
for (let i = 0; i < data.length; i++) {
  data[i] = gray[i] < 0.5 ? 1 : 0
  const off = gray[i] - (data[i] ? 0 : 1)
  if ((i + 1) % width) gray[i + 1] += (off * 7) / 16
  gray[i + width - 1] += (off * 3) / 16
  gray[i + width] += (off * 5) / 16
  gray[i + width + 1] += off / 16
}

// A label is just this: one byte for each dot, row by row.
await printer.print({ width, height, data })
await printer.close()

// Three balls, lit from the top left. 0 is black and 1 is white.
function shade(x, y) {
  const [toRight, down] = [((x % 1) - 0.5) / 0.45, (y - 0.5) / 0.45]
  const towardsYou = Math.sqrt(1 - toRight ** 2 - down ** 2)
  if (Number.isNaN(towardsYou)) return 1 // next to a ball
  const light = towardsYou * 0.6 - toRight * 0.5 - down * 0.6
  return Math.min(Math.max(light, 0.03), 0.97) ** (0.5 + Math.floor(x) / 2)
}
`,
  },
  {
    id: 'batch',
    title: 'A batch',
    code: `import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'

${OPEN}
const size = printer.tape.printableDots * 0.6
const labels = ['USB cables', 'Chargers', 'Adapters'].map((text) =>
  textLabel(text, \`\${size}px sans-serif\`),
)

await printer.print(labels, {
  cut: 'each', // or 'end', for one strip
  margin: 20, // blank dots before and after each label
  onProgress: ({ index, total, state }) => {
    console.log(\`Label \${index + 1} of \${total}: \${state}\`)
  },
})
await printer.close()

${TEXT_LABEL}`,
  },
  {
    id: 'high-resolution',
    title: 'High resolution',
    code: `import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { connect } from 'playground'

${OPEN}
const height = printer.tape.printableDots
const width = height * 2

// There are twice the dots along the tape. So draw everything twice as
// wide, and it prints at its real size.
const canvas = new OffscreenCanvas(width * 2, height)
const context = canvas.getContext('2d')
context.scale(2, 1)

for (let i = 0; i < 36; i++) {
  context.save()
  context.translate(height / 2, height / 2)
  context.rotate((i / 36) * 2 * Math.PI)
  context.fillRect(height / 8, -1, height / 3, 2)
  context.restore()
}
context.font = \`bold \${height * 0.35}px sans-serif\`
context.textBaseline = 'middle'
context.fillText('360', height * 1.1, height / 2)

const image = context.getImageData(0, 0, canvas.width, canvas.height)
const label = bitmapFromImageData(image)
await printer.print(label, { highResolution: true })
await printer.close()
`,
  },
  {
    id: 'protocol',
    title: 'Only the protocol',
    code: `// The same job without PTouchPrinter: make the bytes, and send them
// over any connection that you like.
import {
  encodePages,
  encodeReset,
  StatusReader,
  tapeOfWidth,
} from 'ptouch-web/protocol'
import { connect } from 'playground'

const tape = tapeOfWidth(24) // the tape in the printer
const connection = await connect()
const incoming = connection.incoming[Symbol.asyncIterator]()
const reader = new StatusReader()

const labels = [stripes(8), stripes(16), stripes(32)]
await connection.write(encodeReset())
for (const page of encodePages(labels, { tape })) {
  await connection.write(page)
  await printed()
}
await connection.close()

// The printer loses data that comes too early, so wait until it can
// take the next page.
async function printed() {
  while (true) {
    const { value, done } = await incoming.next()
    if (done) throw new Error('The printer disconnected')
    for (const status of reader.push(value)) {
      console.log(status.type, status.phase)
      if (status.faults.length) throw new Error(status.faults.join())
      const { type, phase } = status
      if (type === 'phase-change' && phase === 'receiving') return
    }
  }
}

function stripes(every) {
  const [width, height] = [240, tape.printableDots]
  const data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) {
    const diagonal = (i % width) + Math.floor(i / width)
    data[i] = diagonal % every < every / 2 ? 1 : 0
  }
  return { width, height, data }
}
`,
  },
]
