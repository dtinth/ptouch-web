/**
 * An open, two-way byte stream to a printer. This is all that the library needs from the outside
 * world, so a new way to reach a printer only has to provide this.
 */
export interface PrinterConnection {
  /**
   * Bytes from the printer, in pieces of any size. It ends when the connection closes and throws when
   * the connection is lost. It is read once. Node.js streams and web `ReadableStream`s both fit.
   */
  readonly incoming: AsyncIterable<Uint8Array>
  /**
   * Sends bytes. The promise settles once they have been handed over. The next call can come before
   * that, for example after a printer error: then its bytes must go out after these.
   */
  write(data: Uint8Array): Promise<void>
  /** Closes the connection and ends {@link incoming}. */
  close(): Promise<void>
  /** Advice for a person whose printer doesn't answer on this kind of connection. */
  readonly noResponseHint?: string
}
