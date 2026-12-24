import { type Bitmap, bitmapFromImageData, DPI, type Tape } from '../src/index.ts'

const inOrder = new Intl.Collator('en', { numeric: true })

/** The image files in something that was chosen, pasted or dropped, by name: 2.png is before 10.png. */
export const imageFilesIn = (data: { files: FileList | null } | null): File[] =>
  [...(data?.files ?? [])]
    .filter((file) => file.type.startsWith('image/'))
    .sort((a, b) => inOrder.compare(a.name, b.name))

/** Decodes every kind of image that the browser can show, SVG too. */
export async function readImage(file: Blob): Promise<ImageBitmap> {
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    return await createImageBitmap(image)
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

export interface ImageLabel {
  bitmap: Bitmap
  /** The size of the image on the tape, in dots. The label itself is as tall as the print area. */
  width: number
  height: number
  /** Whether the image was turned to the left, so that its top comes out of the printer first. */
  rotated: boolean
}

export interface ImageJob {
  labels: ImageLabel[]
  highResolution: boolean
}

interface Size {
  width: number
  height: number
}

/** The size in dots of an image on tape with `room` dots. `tall` means high resolution. */
function fit({ width, height }: Size, room: number): Size & { tall: boolean } {
  const tall = height > room
  const squished = tall ? height / 2 : height
  const scale = Math.min(1, room / squished)
  return { width: width * scale, height: squished * scale, tall }
}

/** Whether an image is taller than wide, and gives a label of an inch or more when it is turned. */
function shouldRotate({ width, height }: Size, room: number): boolean {
  if (height <= width) return false
  const turned = fit({ width: height, height: width }, room)
  return turned.width / (turned.tall ? 2 : 1) >= DPI
}

function turnLeft(image: ImageBitmap): OffscreenCanvas {
  const canvas = new OffscreenCanvas(image.height, image.width)
  const context = canvas.getContext('2d')!
  context.setTransform(0, -1, 1, 0, 0, image.width) // whole numbers, so every pixel stays sharp
  context.drawImage(image, 0, 0)
  return canvas
}

/**
 * Makes a label of each image, with the image in the middle of the tape.
 *
 * An image that is taller than wide is turned, if its label is then at least an inch long.
 *
 * One pixel is one dot if the image fits. A taller one counts as 360 dots per inch: along the tape
 * the printer can do that, but across it there are only 180, so the height is squished to half. If
 * that is still too tall, the whole image gets smaller.
 */
export function labelsFromImages(images: readonly ImageBitmap[], tape: Tape): ImageJob {
  const room = tape.printableDots
  const fitted = images.map((original) => {
    const rotated = shouldRotate(original, room)
    const image = rotated ? turnLeft(original) : original
    return { image, rotated, ...fit(image, room) }
  })
  // It is one setting for the whole job.
  const highResolution = fitted.some(({ tall }) => tall)
  const labels = fitted.map(({ image, rotated, tall, ...size }) => {
    // An image that fits keeps its size next to a taller one: there, a dot is only half as long.
    const stretch = highResolution && !tall ? 2 : 1
    const width = Math.max(1, Math.round(size.width * stretch))
    const height = Math.max(1, Math.round(size.height))
    const canvas = new OffscreenCanvas(width, room)
    const context = canvas.getContext('2d')!
    context.imageSmoothingEnabled = tall
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, Math.floor((room - height) / 2), width, height)
    const bitmap = bitmapFromImageData(context.getImageData(0, 0, width, room))
    return { bitmap, width, height, rotated }
  })
  return { labels, highResolution }
}
