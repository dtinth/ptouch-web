# Protocol notes

The base is Brother's
[raster command reference](https://download.brother.com/welcome/docp100064/cv_pte550wp750wp710bt_eng_raster_102.pdf)
for the PT-E550W, PT-P750W and PT-P710BT. Page and section numbers below are from there.

## What the library takes from the manual

- **Orientation** (p. 19 and 20): the first raster line is the left end of the label. The highest bit
  of the first byte is the top dot.
- **Print areas** (2.3.5): the table in [`tape.ts`](../src/protocol/tape.ts).
- **Lengths** (2.3.3 and 2.3.4): margins of 14 to 900 dots, and labels of 31 to 7086 dots with their
  margins. In high resolution, margins of 28 to 1800 dots, and labels of 60 to 14172 dots.
- **High resolution** (2.3.1, and `ESC i K` bit 6 on p. 37): 360 dpi along the tape and 180 dpi across
  it. The manual marks half cut as "not used in PT-P710BT". It has no such note for high resolution.
- **One page at a time** (p. 40 to 44): send a page, wait for "printing", "printing completed" and
  "receiving", then send the next.
- **Resuming** (p. 40 to 44): start again from the last page that reported "printing".
- **Short labels** (2.3.4): tape under 24.5 mm comes out as 24.5 mm, with the blank part after the label.
- **Compression**: a line that packs to more than 16 bytes goes as one 17-byte literal run. An empty
  line is a single `Z`.

## Test data

- **The driver's test page** (p. 10): the whole first page for a 24 mm PT-P750W. The raster data that
  the library makes must be the same. One line differs: the driver writes its first blank line in the
  long form. The settings differ too, because that printer has half cut and the PT-P710BT hasn't. The
  virtual printer must also be able to print this page.
- **The driver's settings for a PT-P710BT** (p. 11): the library must send the same ones for both
  pages. The picture there leaves out most of the raster data.

## Where real printers differ

"Seen" means recorded on the PT-P710BT that this library was made for. "Reported" means that another
project says so. Those claims haven't been checked here.

| The manual                                    | A real printer                                                                                                                                             | Source                                                                  | What the library does                |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| Leaves out the PT-P710BT's model number       | It is `0x76`                                                                                                                                               | Seen                                                                    | Names the model                      |
| Shows one status message at a time            | Two can arrive in one read, and one can be split                                                                                                           | Seen (joined)                                                           | Rebuilds messages from the stream    |
| Has a flag for an open cover                  | An open cover can look like missing tape                                                                                                                   | Reported by [ptouch-swift](https://github.com/realtomkwok/ptouch-swift) | Says "No tape, or the cover is open" |
| Doesn't say that an error can stick           | A wrong-tape error stays until the power button is pressed                                                                                                 | Reported by [ptouch-swift](https://github.com/realtomkwok/ptouch-swift) | Says so in the message               |
| Doesn't mention Bluetooth                     | The first connection after a pause often fails                                                                                                             | Reported by [ptouch](https://github.com/fjanicki/ptouch)                | Tries to open the port twice         |
| Doesn't mention a gap between labels          | A batch has a blank gap of about one dot at every label change, with and without a cut, even with a margin of 0, and also when all labels are sent at once | Seen                                                                    | The virtual printer adds the gap     |
| Asks to wait for each page                    | Six pages sent at once printed garbage on the sixth, and stray dots on the fifth.                                                                          | Seen                                                                    | Waits for each page                  |
| Doesn't say which models have high resolution | The PT-P710BT has it, at the right length. A line one high-resolution dot wide looks faint                                                                 | Seen                                                                    | Offers `highResolution`              |
| Has no figure for how exact a cut is          | Cuts land up to about 6 dots (0.8 mm) early, and lean by about 1 degree. This may be this one printer                                                      | Seen                                                                    | Offers `cutOffset`                   |

## Readings from the first prints

Read from photos of a PT-P710BT with 24 mm third-party tape, on 2026-12-24. Give or take a dot. The
[photos](../README.md#real-world-testing) are in the README.

- **Blank tape at the start:** it is cut off as its own piece, as the virtual printer expects.
- **Margins of a single label:** about 3 mm at the end that comes out first and 1 mm at the other, for
  margins of 2 mm. So both cuts are about 1 mm early.
- **Cuts in a batch:** about 5 to 6 dots early between labels 1 and 2, and about 4 between 2 and 3. The
  start of a label shows the end of the one before it.
- **The cut test:** 4 at the cut between labels 1 and 2, and 6 between 2 and 3, read from the tape. So
  the middle is 5 again, but two cuts can differ by about 2 dots.
- **What `cutOffset` does about it:** it ends each page that many lines later than its label. The gap
  between two pages moves along. The blank tape at the start is cut early too, and no data can change
  that. So the first label keeps that much more blank tape at its start, unless its margin takes it up.
- **Lean:** about 1 degree, the same way at every cut.
- **Gap:** at every label change, and nowhere else. The printer also stops to cut in the middle of a
  label, and leaves no gap there.
- **No blank line is sent:** a batch of black labels with a margin of 0 has exactly its own raster
  lines in every page, compressed or not.
- **Without waiting:** six labels of 180 lines, sent as one block. Stray dots start near the end of the
  fifth label, and the sixth is garbled. The cause isn't known.

## Still unknown

The [test bench](../test-bench) is made to find these out.

- How many pieces `feedAndCut()` makes.
- Whether WebUSB works with the PT-P710BT on a Mac.
