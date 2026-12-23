export type { PrinterConnection } from './connection.ts'
export { PTouchError, type PTouchErrorCode, type PTouchErrorOptions } from './errors.ts'
export {
  PTouchPrinter,
  type PrinterOptions,
  type PrintOptions,
  type PrintProgress,
} from './printer.ts'
export {
  type Bitmap,
  type BitmapFromImageOptions,
  bitmapFromImageData,
  DPI,
  dotsToMm,
  HIGH_RESOLUTION_DPI,
  type ImageDataLike,
  type LabelOptions,
  type Media,
  mmToDots,
  type PadOptions,
  padBitmap,
  type PrinterFault,
  type PrinterStatus,
  type StatusType,
  type Tape,
  TAPES,
  tapeOfWidth,
} from './protocol/index.ts'
