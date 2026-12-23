import { playwright } from 'vite-plus/test/browser-playwright'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { defineConfig } from 'vite-plus'

// Set this to use a browser other than the one that Playwright installs.
const { CHROMIUM_PATH } = process.env

export default defineConfig({
  root: 'test-bench',
  // One HTML file, so that the test bench also works when it is opened from a disk.
  plugins: [viteSingleFile()],
  build: { outDir: '../dist-test-bench', emptyOutDir: true },
  pack: {
    entry: {
      index: 'src/index.ts',
      protocol: 'src/protocol/index.ts',
      'web-serial': 'src/io/web-serial.ts',
      'web-usb': 'src/io/web-usb.ts',
      'virtual-printer': 'src/virtual/index.ts',
    },
    platform: 'neutral',
    target: 'es2023',
    dts: true,
    sourcemap: true,
    fixedExtension: false,
    publint: true,
  },
  test: {
    root: '.',
    coverage: { include: ['src/**'], reporter: ['text', 'html'] },
    projects: [
      {
        test: { name: 'node', root: '.', include: ['tests/node/**/*.test.ts'] },
      },
      {
        test: {
          name: 'browser',
          root: '.',
          include: ['tests/browser/**/*.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({
              launchOptions: CHROMIUM_PATH
                ? { executablePath: CHROMIUM_PATH, args: ['--no-sandbox'] }
                : {},
            }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
  fmt: { semi: false, singleQuote: true, printWidth: 100, ignorePatterns: ['CHANGELOG.md'] },
  lint: {
    options: { typeAware: true, typeCheck: true },
    ignorePatterns: ['dist', 'dist-test-bench'],
  },
})
