/** What the page tells the worker. */
export type ToWorker =
  | { type: 'run'; code: string; image?: ImageBitmap }
  /** The answer to a call. */
  | { type: 'answer'; call: number; error?: string; noResponseHint?: string }
  | { type: 'incoming'; connection: number; data: Uint8Array }
  | { type: 'ended'; connection: number; error?: string }

/** What the worker tells the page. */
export type FromWorker =
  | { type: 'open'; call: number }
  | { type: 'write'; call: number; connection: number; data: Uint8Array }
  | { type: 'close'; call: number; connection: number }
  | { type: 'console'; text: string }
  | { type: 'finished'; error?: string }
