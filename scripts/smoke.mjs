// Prints a batch to the virtual printer with the built package, as an app would import it. It uses
// nothing from Node.js, so it also runs on Bun.
import { bitmapFromImageData, PTouchPrinter } from 'ptouch-web'
import { encodeJob, tapeOfWidth } from 'ptouch-web/protocol'
import { VirtualPrinter } from 'ptouch-web/virtual-printer'
// These two must load without a browser, so that an app can import them on a server.
import { isSerialSupported } from 'ptouch-web/web-serial'
import { isUsbSupported } from 'ptouch-web/web-usb'

function check(ok, what) {
  if (!ok) throw new Error(`Failed: ${what}`)
  console.log(`✓ ${what}`)
}

const image = { width: 200, height: 128, data: new Uint8ClampedArray(200 * 128 * 4) }
for (let i = 3; i < image.data.length; i += 8) image.data[i] = 255
const label = bitmapFromImageData(image)

const device = new VirtualPrinter()
const printer = await PTouchPrinter.open(device.connect())
await printer.print([label, label, label])
await printer.close()
check(device.pagesPrinted === 3, 'prints a batch of three')
check(device.violations.length === 0, "follows Brother's manual")
const printed = device.pieces.at(-1).segments[0].label
check(String(printed.data) === String(label.data), 'prints the same picture')
check(encodeJob([label], { tape: tapeOfWidth(24) }).length > 100, 'encodes a job without a printer')
check(typeof isSerialSupported() === 'boolean', 'loads Web Serial support')
check(typeof isUsbSupported() === 'boolean', 'loads WebUSB support')
