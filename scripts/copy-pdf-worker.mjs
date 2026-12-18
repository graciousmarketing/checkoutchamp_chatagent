// Copies pdf.js's worker into public/ so the admin page can read PDFs in the browser. Runs before dev and build.
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
mkdirSync('public/vendor', { recursive: true })
copyFileSync(require.resolve('pdfjs-dist/build/pdf.worker.min.mjs'), 'public/vendor/pdf.worker.min.mjs')
