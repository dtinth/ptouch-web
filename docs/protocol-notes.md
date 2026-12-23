# Protocol notes

The base is Brother's
[raster command reference](https://download.brother.com/welcome/docp100064/cv_pte550wp750wp710bt_eng_raster_102.pdf)
for the PT-E550W, PT-P750W and PT-P710BT. Page and section numbers below are from there.

## What the library takes from the manual

- **Orientation** (p. 19 and 20): the first raster line is the left end of the label. The highest bit
  of the first byte is the top dot.
- **Print areas** (2.3.5): the table in [`tape.ts`](../src/protocol/tape.ts).
- **Lengths**: margins of 14 to 900 dots, and labels of 31 to 7086 dots with their
  margins.
- **One page at a time** (p. 40 to 44): send a page, wait for "printing", "printing completed" and
  "receiving", then send the next.
- **Resuming** (p. 40 to 44): start again from the last page that reported "printing".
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

| The manual                                   | A real printer                                             | Source                                                                  | What the library does                |
| -------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| Leaves out the PT-P710BT's model number      | It is `0x76`                                               | Seen                                                                    | Names the model                      |
| Shows one status message at a time           | Two can arrive in one read, and one can be split           | Seen (joined)                                                           | Rebuilds messages from the stream    |
| Has a flag for an open cover                 | An open cover can look like missing tape                   | Reported by [ptouch-swift](https://github.com/realtomkwok/ptouch-swift) | Says "No tape, or the cover is open" |
| Doesn't say that an error can stick          | A wrong-tape error stays until the power button is pressed | Reported by [ptouch-swift](https://github.com/realtomkwok/ptouch-swift) | Says so in the message               |
| Makes tape under 24.5 mm come out as 24.5 mm | The blank tape is added after the label, up to about 25 mm | Reported by [BrotherKeeper](https://github.com/jkrauska/BrotherKeeper)  | The virtual printer adds it there    |
| Doesn't mention Bluetooth                    | The first connection after a pause often fails             | Reported by [ptouch](https://github.com/fjanicki/ptouch)                | Tries to open the port twice         |

## Still unknown

The [test bench](../test-bench) is made to find these out.

- Whether the blank tape at the start of a job is cut off as its own piece.
- Whether cuts between short labels in a batch land where they should.
- Whether margins of 0 work, and how far off the cuts are.
- How many pieces `feedAndCut()` makes.
- Whether WebUSB works with the PT-P710BT on a Mac.
