'use client'
/**
 * Reads the text out of an uploaded file in the browser, so a 25 MB file never has to be sent to the server (Vercel
 * rejects request bodies over 4.5 MB). Only the text goes into the entry; the file itself is not stored.
 */
import { UPLOAD_MAX_BYTES } from './training-limits'

export interface FileText { text: string; pages?: number }

export class FileTextError extends Error {}

const ext = (name: string) => (name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '')

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(parseInt(e[1].toLowerCase() === 'x' ? e.slice(2) : e.slice(1), e[1].toLowerCase() === 'x' ? 16 : 10)) : ENTITIES[e.toLowerCase()] ?? m)

/** Tidies extracted text: unix newlines, no trailing spaces, at most one blank line in a row. */
export function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

async function pdfText(buf: ArrayBuffer): Promise<FileText> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs'
  const task = pdfjs.getDocument({ data: new Uint8Array(buf) })
  const pdf = await task.promise
  const out: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const tc = await page.getTextContent()
    out.push(tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''))
    page.cleanup()
  }
  await task.destroy()
  return { text: out.join('\n\n'), pages: pdf.numPages }
}

async function officeText(buf: ArrayBuffer, kind: 'docx' | 'pptx'): Promise<FileText> {
  const { unzipSync, strFromU8 } = await import('fflate')
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(new Uint8Array(buf), { filter: (f) => kind === 'docx' ? f.name === 'word/document.xml' : /^ppt\/slides\/slide\d+\.xml$/.test(f.name) })
  } catch { throw new FileTextError('This file could not be opened. Is it a real Word or PowerPoint file?') }
  const xmlText = (xml: string) => decode(xml
    .replace(/<w:tab\/>/g, '\t').replace(/<(w:br|a:br)\b[^>]*\/>/g, '\n')
    .replace(/<\/(w:p|a:p)>/g, '\n').replace(/<[^>]+>/g, ''))
  if (kind === 'docx') {
    const doc = files['word/document.xml']
    if (!doc) throw new FileTextError('No text was found in this Word file.')
    return { text: xmlText(strFromU8(doc)) }
  }
  const slides = Object.keys(files).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
  return { text: slides.map((n, i) => `Slide ${i + 1}\n${xmlText(strFromU8(files[n]))}`).join('\n\n'), pages: slides.length }
}

function htmlText(src: string): string {
  const doc = new DOMParser().parseFromString(src, 'text/html')
  doc.querySelectorAll('script,style,noscript,template,svg').forEach((n) => n.remove())
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'))
  doc.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,section,article').forEach((n) => n.append('\n'))
  return (doc.body?.textContent ?? '').replace(/[ \t]+/g, ' ')
}

/** Very small RTF reader: drops control words and groups like fonts and colours, keeps the text. */
function rtfText(src: string): string {
  return src
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|\*)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, '')
    .replace(/\\par[d]?\b ?/g, '\n').replace(/\\tab\b ?/g, '\t')
    .replace(/\\'([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, n: string) => String.fromCharCode((Number(n) + 65536) % 65536))
    .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '').replace(/\\([\\{}])/g, '$1')
}

/** Reads a file's text. Throws FileTextError with a message to show the person. */
export async function readFileText(file: File): Promise<FileText> {
  if (file.size > UPLOAD_MAX_BYTES) throw new FileTextError(`"${file.name}" is ${(file.size / 1048576).toFixed(1)} MB. Files can be up to 25 MB.`)
  if (!file.size) throw new FileTextError(`"${file.name}" is empty.`)
  const type = ext(file.name)
  let result: FileText
  try {
    if (type === 'pdf') result = await pdfText(await file.arrayBuffer())
    else if (type === 'docx' || type === 'pptx') result = await officeText(await file.arrayBuffer(), type)
    else if (type === 'doc' || type === 'ppt' || type === 'xls' || type === 'xlsx') throw new FileTextError(`".${type}" files can't be read here. Save it as PDF, .docx or .txt and upload that.`)
    else {
      const raw = await file.text()
      if (type === 'html' || type === 'htm') result = { text: htmlText(raw) }
      else if (type === 'rtf') result = { text: rtfText(raw) }
      else if (type === 'json') { try { result = { text: JSON.stringify(JSON.parse(raw), null, 2) } } catch { result = { text: raw } } }
      else {
        if (/[\u0000-\u0008\u000e-\u001f]/.test(raw.slice(0, 2000))) throw new FileTextError(`"${file.name}" doesn't look like a text file. Upload a PDF, Word (.docx), PowerPoint (.pptx) or text file.`)
        result = { text: raw }
      }
    }
  } catch (e) {
    if (e instanceof FileTextError) throw e
    const msg = e instanceof Error ? e.message : ''
    throw new FileTextError(/password/i.test(msg) ? `"${file.name}" is password-protected. Remove the password and try again.` : `"${file.name}" could not be read${msg ? ` (${msg})` : ''}.`)
  }
  const text = tidy(result.text)
  if (!text) throw new FileTextError(`No text was found in "${file.name}". If it's a scanned document or an image, the text can't be read: copy it in by hand instead.`)
  return { ...result, text }
}
