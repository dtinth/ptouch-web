// The globals that the core may use. Browsers, Node.js, Bun and Deno all have them.
declare function setTimeout(callback: () => void, ms: number): unknown
declare function clearTimeout(timer: unknown): void
interface AbortSignal {
  readonly aborted: boolean
  throwIfAborted(): void
}
