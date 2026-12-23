import type { PrinterConnection } from '../src/index.ts'
import { Inbox } from './inbox.ts'

/**
 * Keeps one real connection open for many runs. Each run opens and closes a connection as a real app
 * does, but a Bluetooth port doesn't like to be closed and opened again all the time.
 */
export class SharedConnection {
  readonly #connection: PrinterConnection
  #current: Inbox | undefined
  #lost: { error: unknown } | undefined

  constructor(connection: PrinterConnection, onLost: (error: unknown) => void) {
    this.#connection = connection
    void this.#read().then((error) => {
      this.#lost = { error }
      this.#current?.end(error)
      onLost(error)
    })
  }

  /** A connection for one run. It replaces the one before it. */
  open(): PrinterConnection {
    if (this.#lost) throw this.#lost.error
    this.#current?.end()
    const incoming = new Inbox()
    this.#current = incoming
    const { noResponseHint } = this.#connection
    return {
      incoming,
      write: async (data) => {
        if (this.#current !== incoming) throw new Error('This connection was closed.')
        await this.#connection.write(data)
      },
      close: async () => {
        if (this.#current === incoming) this.#current = undefined
        incoming.end()
      },
      ...(noResponseHint ? { noResponseHint } : {}),
    }
  }

  close(): Promise<void> {
    return this.#connection.close()
  }

  async #read(): Promise<unknown> {
    try {
      for await (const chunk of this.#connection.incoming) this.#current?.push(chunk)
      return new Error('The printer disconnected.')
    } catch (error) {
      return error
    }
  }
}
