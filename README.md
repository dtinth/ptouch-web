# ptouch-web

Print labels on Brother P-touch printers from JavaScript, over Bluetooth or USB.

- **No driver and no dependencies.** The browser talks to the printer directly.
- **Batches.** Many labels in one job, with compression and a cut after each label or only at the end.
- **Real errors.** An open cover or missing tape gives an error that says so, and where to go on.
- **A protocol without a browser.** Use the raster protocol alone, or bring your own IO on Node.js or Bun.
- **A virtual printer.** Test your app, or show a preview, without using tape.

> [!NOTE]
> This is new, and it isn't on npm yet. The tests run against the virtual printer. The first prints on
> a real PT-P710BT came out right, and more are under way: see [what is tested](#what-is-tested).

## Print a label

```ts
import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { requestSerialConnection } from 'ptouch-web/web-serial'

button.addEventListener('click', async () => {
  // Bluetooth. For USB, use requestUsbConnection() from 'ptouch-web/web-usb'.
  const printer = await PTouchPrinter.open(await requestSerialConnection())

  // A label must be as tall as the tape's print area. 24 mm tape has 128 dots.
  const canvas = new OffscreenCanvas(400, printer.tape.printableDots)
  const context = canvas.getContext('2d')
  context.font = '80px sans-serif'
  context.fillText('Hello', 10, 95)
  const label = bitmapFromImageData(context.getImageData(0, 0, canvas.width, canvas.height))

  await printer.print(label)
  await printer.close()
})
```

The printer has 180 dots per inch in both directions. `mmToDots()` and `dotsToMm()` convert.

## Print in high resolution

High resolution has 360 dots per inch along the tape. The height stays the same, because that is the
print head. So make the label twice as wide, and stretch what you draw:

```ts
const canvas = new OffscreenCanvas(800, printer.tape.printableDots) // as long as 400 normal dots
const context = canvas.getContext('2d')
context.scale(2, 1)
// Draw as usual, then turn it into a label as above.

await printer.print(label, { highResolution: true })
```

For lengths, use `mmToDots(50, HIGH_RESOLUTION_DPI)`.

## Print a batch

```ts
await printer.print([one, two, three], {
  onProgress: ({ index, total, state }) => console.log(`${index + 1} of ${total}: ${state}`),
})
```

A job starts with about 25 mm of blank tape, because the cutter sits that far from the print head. A
batch pays this once.

| Option           | Default  | What it does                                                                          |
| ---------------- | -------- | ------------------------------------------------------------------------------------- |
| `cut`            | `'each'` | `'each'` cuts after every label. `'end'` gives one strip.                             |
| `chain`          | `false`  | Keeps the last label inside. The next job pushes it out, with no blank tape.          |
| `margin`         | `14`     | Blank dots before and after each label. 14 dots are 2 mm. In high resolution, 28 are. |
| `highResolution` | `false`  | Prints 360 dots per inch along the tape.                                              |
| `compress`       | `true`   | Sends less data.                                                                      |
| `signal`         |          | An `AbortSignal` that stops the job before its next label.                            |
| `onProgress`     |          | Called when a label is sent, prints, and is done.                                     |

`printer.feedAndCut()` pushes out a label that `chain` kept inside.

The printer feeds one blank dot between two labels, even with a `margin` of 0. If a picture must run on
without a gap, print it as one long label.

## When something goes wrong

Every failure is a `PTouchError` with a `code` for your program and a `message` for people.

```ts
try {
  await printer.print(labels)
} catch (error) {
  if (error instanceof PTouchError && error.code === 'cover-open') {
    await askToCloseTheCover()
    await printer.print(labels.slice(error.resumeFrom))
  }
}
```

`resumeFrom` follows Brother's rule: start again from the last label that began to print.

## Where it works

| Connection | Import                  | Browsers                      |
| ---------- | ----------------------- | ----------------------------- |
| Bluetooth  | `ptouch-web/web-serial` | Chrome and Edge on a computer |
| USB        | `ptouch-web/web-usb`    | Chrome and Edge               |

Safari and every browser on iPhone and iPad can't do either. The page must use HTTPS or `localhost`.

**Bluetooth on a Mac**

1. Pair the printer in the Bluetooth settings.
2. Press **Cancel** if the Mac offers to add it as a printer.
3. Pick the port whose name starts with `cu.`
4. If the printer doesn't answer, remove it from the Bluetooth settings and pair it again.

**USB**

- The system's own printer driver may hold the printer. On a Mac, remove it from Printers & Scanners.
- Windows needs the WinUSB driver.

The protocol is the one for the PT-P710BT, PT-P750W and PT-E550W. Only the PT-P710BT is a target so
far. Features that it lacks, such as half cut, are left out.

## Use it without a browser

The core needs one small interface:

```ts
interface PrinterConnection {
  incoming: AsyncIterable<Uint8Array>
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
}
```

A Node.js socket fits as it is:

```ts
const printer = await PTouchPrinter.open({
  incoming: socket,
  write: (data) =>
    new Promise((resolve, reject) => {
      socket.write(data, (error) => (error ? reject(error) : resolve()))
    }),
  close: async () => void socket.destroy(),
})
```

Or skip IO completely, and make the bytes yourself:

```ts
import { encodeJob, parseStatus, tapeOfWidth } from 'ptouch-web/protocol'

const bytes = encodeJob([label], { tape: tapeOfWidth(24) })
```

For a batch, make one page at a time with `encodePage()`, and wait for the printer after each. It loses
data that comes too early.

## Test without a printer

The virtual printer is the other side of the protocol. It reads the bytes, answers like a printer,
and keeps the tape that would come out.

```ts
import { VirtualPrinter } from 'ptouch-web/virtual-printer'

const device = new VirtualPrinter()
const printer = await PTouchPrinter.open(device.connect())
await printer.print([one, two])

device.pieces // blank tape, then label one, then label two
device.violations // anything that Brother's manual doesn't allow
```

It can also run out of tape, open its cover in the middle of a label, or go out of range.

## What is tested

| Checked                                                                         | How                        |
| ------------------------------------------------------------------------------- | -------------------------- |
| The bytes match the test pages in Brother's manual                              | Unit test                  |
| Batches, cuts, chain printing, errors, resuming                                 | Virtual printer            |
| Web Serial and WebUSB: split messages, stalls, lost connections                 | Chromium with fake devices |
| The core runs without a browser                                                 | Node.js and Bun            |
| Status messages from a real PT-P710BT are read correctly                        | Recorded over Bluetooth    |
| Direction, lengths, compression, high resolution, batches and cuts on real tape | PT-P710BT, over Bluetooth  |
| **Chain printing, errors and USB on real tape**                                 | **Not yet**                |

The [test bench](https://dtinth.github.io/ptouch-web/) is a page with fourteen prints for a real
printer. It shows what each one should look like. [Protocol notes](docs/protocol-notes.md) lists what
Brother's manual says, where real printers differ, and what is still unknown.

## Credits

This library builds on [dtinth/p-touch-webusb](https://github.com/dtinth/p-touch-webusb) and
[treideme/brother_pt](https://github.com/treideme/brother_pt). It follows Brother's
[raster command reference](https://download.brother.com/welcome/docp100064/cv_pte550wp750wp710bt_eng_raster_102.pdf).

Apache-2.0. This project is not connected with Brother.
