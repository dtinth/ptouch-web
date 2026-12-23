/**
 * TIFF PackBits, the compression that the printer calls "TIFF" mode.
 *
 * A header byte says what follows:
 * - `0` to `127`: copy the next `n + 1` bytes as they are.
 * - `-1` to `-127`: repeat the next byte `1 - n` times.
 */
export function packBits(input: Uint8Array): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < input.length) {
    const run = runLength(input, i)
    if (run >= 2) {
      out.push((1 - run) & 0xff, input[i]!)
      i += run
      continue
    }
    const start = i
    while (i < input.length && i - start < 128 && runLength(input, i) < 2) i++
    out.push(i - start - 1, ...input.subarray(start, i))
  }
  return Uint8Array.from(out)
}

/** Reverses {@link packBits}. Throws a `RangeError` if the input is cut short. */
export function unpackBits(input: Uint8Array): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < input.length) {
    const header = input[i++]!
    if (header === 0x80) continue // defined as "do nothing"
    if (header < 0x80) {
      if (i + header + 1 > input.length) throw new RangeError('PackBits data is cut short')
      out.push(...input.subarray(i, i + header + 1))
      i += header + 1
    } else {
      if (i >= input.length) throw new RangeError('PackBits data is cut short')
      out.push(...Array.from<number>({ length: 257 - header }).fill(input[i++]!))
    }
  }
  return Uint8Array.from(out)
}

function runLength(input: Uint8Array, start: number): number {
  let end = start + 1
  while (end < input.length && end - start < 128 && input[end] === input[start]) end++
  return end - start
}
