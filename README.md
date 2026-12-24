# ptouch-web

Print labels on Brother P-touch printers from JavaScript, over Bluetooth or USB.

- **No driver and no dependencies.** The browser talks to the printer directly.
- **Batches.** Many labels in one job, with compression and a cut after each label or only at the end.
- **Real errors.** An open cover or missing tape gives an error that says so, and where to go on.
- **A protocol without a browser.** Use the raster protocol alone, or bring your own IO on Node.js or Bun.
- **A virtual printer.** Test your app, or show a preview, without using tape.

> [!NOTE]
> This is new. The first prints on a real PT-P710BT came out right, and more are under way: see
> [real-world testing](#real-world-testing). Releases on npm start at 0.1.0.

**[Try it in the playground](https://dtinth.github.io/ptouch-web/playground/)**: paste or drop your
images, see the tape, and print them.

## Print a label

```sh
npm install ptouch-web
```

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
| `cutOffset`      | `0`      | Dots to correct the cuts by: see [correct the cuts](#correct-the-cuts).               |
| `compress`       | `true`   | Sends less data.                                                                      |
| `signal`         |          | An `AbortSignal` that stops the job before its next label.                            |
| `onProgress`     |          | Called when a label is sent, prints, and is done.                                     |

`printer.feedAndCut()` pushes out a label that `chain` kept inside.

The printer feeds one blank dot between two labels, even with a `margin` of 0. If a picture must run on
without a gap, print it as one long label.

### Correct the cuts

A printer may cut a little too early. Then each label loses its end, which shows up at the start of the
next one. These three images, for 24 mm tape, show how much:

![Cut test, label 1](docs/cut-test/cut-test-1.png)

![Cut test, label 2](docs/cut-test/cut-test-2.png)

![Cut test, label 3](docs/cut-test/cut-test-3.png)

1. Save the images, and drop all three together on the
   [playground](https://dtinth.github.io/ptouch-web/playground/), while its queue is empty.
2. Print them. The page sets the margin and the cut offset to 0 for this.
3. On labels 2 and 3, look at the edge next to the numbers. The highest number with a bar at that edge
   is your cut offset. If the two labels differ, use the number in the middle: a cut can lean a little.
4. Set the cut offset, and print them again. Now both numbers are 0, or as far below 0 as above it.

In your own code, it is `cutOffset`:

```ts
await printer.print([one, two, three], { cutOffset: 5 })
```

- The unit is 1/180 inch, in high resolution too. If a printer cuts late, use a negative number.
- Keep `margin` at least as long as the offset. With less, the first label starts with a bit of blank
  tape, and the gap between two labels falls inside the second one.
- A cut that leans still leans.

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

**Bluetooth**

- On a Mac, see [pair on a Mac](#pair-on-a-mac).
- On other systems, it hasn't been tried yet.

**USB**

- It hasn't been tried on a real printer yet.
- Over the cable, the printer isn't in the list of serial ports. Use `requestUsbConnection()`, or
  **Connect over USB** in the playground.
- The system's own printer driver may hold the printer. On a Mac, remove it from Printers & Scanners.
- Windows needs the WinUSB driver.

The protocol is the one for the PT-P710BT, PT-P750W and PT-E550W. Only the PT-P710BT is a target so
far. Features that it lacks, such as half cut, are left out.

## Pair on a Mac

Pair in macOS first, and then connect in Chrome.

1. Turn the printer on, and pair it in the Bluetooth settings. If the Mac asks for a code, try `0000`.
2. If the Mac offers to add it to Printers & Scanners, press **Cancel**.
3. In Chrome, pick the port that starts with `cu.` and has the printer's name. The one that ends in
   “Paired” didn't open when we tried it.

<img src="docs/chrome-port-picker.webp" width="452" alt="Chrome's list of serial ports, with cu.PT-P710BT5676 selected">

**If the printer doesn't answer**

Remove it from the Bluetooth settings, and pair it again. You don't need to turn Bluetooth off. On the
Mac we tested, this was needed each time the printer had been turned on. We don't know why.

The Terminal can do it too, with [blueutil](https://github.com/toy/blueutil). Its `--unpair` is still
experimental.

```sh
brew install blueutil
blueutil --paired                 # shows the printer's address
blueutil --unpair <address>
blueutil --pair <address> 0000
```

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

For a batch, take one page at a time from `encodePages()`, and wait for the printer after each. It loses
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

## Automatic tests

| Checked                                                         | How                        |
| --------------------------------------------------------------- | -------------------------- |
| The bytes match the test pages in Brother's manual              | Unit test                  |
| Batches, cuts, chain printing, errors, resuming                 | Virtual printer            |
| Web Serial and WebUSB: split messages, stalls, lost connections | Chromium with fake devices |
| The core runs without a browser                                 | Node.js and Bun            |
| Status messages from a real PT-P710BT are read correctly        | Recorded over Bluetooth    |

## Real-world testing

The [test bench](https://dtinth.github.io/ptouch-web/) is a page with fourteen prints for a real
printer. Seven have been tried so far, on a PT-P710BT with 24 mm third-party tape, from Chrome on a
Mac over Bluetooth.

**What works**

- Direction, lengths, compression, batches and automatic cuts.
- High resolution.

**What to know**

- **Labels in a batch have a gap.** The printer adds about one blank dot between two labels, even with
  a `margin` of 0.
- **Cuts land early.** On this printer they are about 4 to 6 dots (0.6 to 0.8 mm) early, and lean by
  about 1 degree. Other software gives the same result on it, so it may be this one printer.
  The [cut test](#the-cut-test) gives a [`cutOffset`](#correct-the-cuts) of 5 for it. No print with that
  offset has confirmed it yet.
- **The printer needs the library's pauses.** When six labels went out at once, the sixth was garbled.
- **The finest lines are faint.** A line one high-resolution dot wide hardly shows.

**Not reported yet**

- Magic eye, twins, Thai text, flip-book, chain printing, the 20 cm label, and going on after an error.
- Everything over USB.

In each pair below, the top picture is what the virtual printer expected at that time, in the colors of
the tape. The bottom one is a photo, cropped and straightened. Distances in the photos are estimates.
Letters can differ a little, because each computer uses its own font.
[Protocol notes](docs/protocol-notes.md) has the details.

### Which way is up?

The label isn't flipped or cut off, and the frame, one dot thick, is whole.

![Expected: a label that says “This way up”, with a different shape in each corner](docs/real-world/compass-expected.png)
![Photo: a label that says “This way up”, with a different shape in each corner](docs/real-world/compass-real.webp)

### The paper piano

Held against a real piano, the white keys are close enough. The test bench has since moved the black
keys, to match one too.

![Expected: one octave of piano keys with a ruler](docs/real-world/piano-expected.png)
![Photo: one octave of piano keys with a ruler](docs/real-world/piano-real.webp)

### The maze across the cuts

Three labels in one batch. The left end of labels 2 and 3 shows the early cut, and then the gap.

![Expected: a maze over three labels](docs/real-world/maze-expected.png)
![Photo: a maze over three labels](docs/real-world/maze-real.webp)

### The cutter's staircase

Each bar starts one dot further in, so the bars at an edge show how far off the cut is.

![Expected: three labels with numbered bars at both ends](docs/real-world/staircase-expected.png)
![Photo: three labels with numbered bars at both ends](docs/real-world/staircase-real.webp)

### The cut test

Three labels with a cut offset of 0. The bars at the left edge of label 2 go down to 4 on the tape, and
those of label 3 go up to 6. So the offset is 5. The numbers differ because the cuts are not all the
same: they lean, and may move by a dot. The images now say “bar” instead of “black”, because this tape
prints white.

![Expected: three labels with numbered bars where they are cut](docs/real-world/cut-test-expected.png)
![Photo: three labels with numbered bars where they are cut](docs/real-world/cut-test-real.webp)

### The garland

One strip without cuts. The rope still has a gap at every join.

![Expected: six flags on a rope that spell “ptouch”](docs/real-world/garland-expected.png)
![Photo: six flags on a rope that spell “ptouch”](docs/real-world/garland-real.webp)

### The eye test

Normal resolution on the left, high resolution on the right. Both labels are equally long. Stripes 3 and
4 are one high-resolution dot wide on the right.

![Expected: two labels with an eye and four blocks of stripes](docs/real-world/eye-test-expected.png)
![Photo: two labels with an eye and four blocks of stripes](docs/real-world/eye-test-real.webp)

### The impatient garland

An experiment that the library doesn't do: all six labels went out without waiting. The gaps stay, and
the last flag is garbled.

![Expected: six flags on a rope that spell “nowait”](docs/real-world/impatient-garland-expected.png)
![Photo: six flags on a rope that spell “nowait”](docs/real-world/impatient-garland-real.webp)

## Credits

This library builds on [dtinth/p-touch-webusb](https://github.com/dtinth/p-touch-webusb) and
[treideme/brother_pt](https://github.com/treideme/brother_pt). It follows Brother's
[raster command reference](https://download.brother.com/welcome/docp100064/cv_pte550wp750wp710bt_eng_raster_102.pdf).

Apache-2.0. This project is not connected with Brother.
