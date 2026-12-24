import { type Bitmap, bitmapFromImageData, type Tape } from '../src/index.ts'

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
}

export interface ImageJob {
  labels: ImageLabel[]
  highResolution: boolean
}

/**
 * Makes a label of each image, with the image in the middle of the tape.
 *
 * One pixel is one dot if the image fits. A taller one counts as 360 dots per inch: along the tape
 * the printer can do that, but across it there are only 180, so the height is squished to half. If
 * that is still too tall, the whole image gets smaller.
 */
export function labelsFromImages(images: readonly ImageBitmap[], tape: Tape): ImageJob {
  const room = tape.printableDots
  // It is one setting for the whole job.
  const highResolution = images.some((image) => image.height > room)
  const labels = images.map((image) => {
    const tall = image.height > room
    const squished = tall ? image.height / 2 : image.height
    const scale = Math.min(1, room / squished)
    const height = Math.max(1, Math.round(squished * scale))
    // An image that fits keeps its size next to a taller one: there, a dot is only half as long.
    const stretch = highResolution && !tall ? 2 : 1
    const width = Math.max(1, Math.round(image.width * scale * stretch))

    const canvas = new OffscreenCanvas(width, room)
    const context = canvas.getContext('2d')!
    context.imageSmoothingEnabled = tall
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, Math.floor((room - height) / 2), width, height)
    return { bitmap: bitmapFromImageData(context.getImageData(0, 0, width, room)), width, height }
  })
  return { labels, highResolution }
}
