/// <reference lib="es2022.intl" />
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { REVIEW_LIMITS } from '../../shared/reviewProtocol'
import {
  beginIndex, getBookPage, getBookPages, getIndexSummary, revisionOf, saveIndex,
  type BookPage, type IndexSummary,
} from './bookStorage'

type Embed = (texts: string[], signal?: AbortSignal) => Promise<number[][]>
export type IndexProgress = { phase: 'reading' | 'embedding'; done: number; total: number }
const MAX_PASSAGE = 1600
const VECTOR_SIZE = 768

// Keep offsets into the original text. Overlap protects words at page-chunk boundaries.
export function splitPassages(text: string): BookPage['passages'] {
  const passages: BookPage['passages'] = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + MAX_PASSAGE)
    if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--
    if (text.slice(start, end).trim()) passages.push({ start, end })
    if (end === text.length) break
    start = end - 120
    if (/[\uDC00-\uDFFF]/.test(text[start])) start++
  }
  return passages
}

async function extractText(pdf: PDFDocumentProxy, number: number): Promise<string> {
  const page = await pdf.getPage(number)
  const content = await page.getTextContent()
  return content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '')
    .join('').replace(/[ \t]+/g, ' ').trim()
}

// Only this explicit settings action builds an index. A saved page with no text
// means that PDF.js successfully checked it, not that reading it failed.
export async function buildBookIndex(
  pdfId: string, pdf: PDFDocumentProxy, embed: Embed, signal: AbortSignal,
  notify: (progress: IndexProgress) => void,
): Promise<IndexSummary['status']> {
  const revision = await revisionOf(pdf)
  signal.throwIfAborted()
  await beginIndex(pdfId, revision)
  const summary: IndexSummary = { pdfId, revision, status: 'partial' }
  try {
    const pages = await getBookPages(pdfId, revision, pdf.numPages)
    const checked = new Set(pages.map(page => page.pageNumber))
    notify({ phase: 'reading', done: checked.size, total: pdf.numPages })
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      signal.throwIfAborted()
      if (checked.has(pageNumber)) continue
      const text = await extractText(pdf, pageNumber)
      const page = { pdfId, revision, pageNumber, text, passages: splitPassages(text) }
      await saveIndex(summary, [page])
      pages.push(page)
      notify({ phase: 'reading', done: pages.length, total: pdf.numPages })
    }
    const passages = pages.flatMap(page => page.passages.map(passage => ({ page, passage })))
    const pending = passages.filter(item => !item.passage.vector)
    const total = passages.length
    for (let offset = 0; offset < pending.length; offset += 8) {
      signal.throwIfAborted()
      notify({ phase: 'embedding', done: total - pending.length + offset, total })
      const batch = pending.slice(offset, offset + 8)
      const vectors = await embed(batch.map(({ page, passage }) => page.text.slice(passage.start, passage.end)), signal)
      if (vectors.length !== batch.length || vectors.some(vector => !validVector(vector))) {
        throw new Error('Invalid embedding response')
      }
      batch.forEach(({ passage }, index) => { passage.vector = Float32Array.from(vectors[index]) })
      await saveIndex(summary, [...new Set(batch.map(item => item.page))])
    }
    summary.status = total ? 'complete' : 'empty'
    await saveIndex(summary)
    return summary.status
  } catch (error) {
    if (signal.aborted) return 'partial'
    await saveIndex({ ...summary, status: 'failed' })
    throw error
  }
}

function validVector(vector: number[]): boolean {
  return Array.isArray(vector) && vector.length === VECTOR_SIZE && vector.every(Number.isFinite)
}

async function activeRevision(pdfId: string, pdf: PDFDocumentProxy) {
  const saved = await getIndexSummary(pdfId)
  if (saved && saved.revision === await revisionOf(pdf)) return saved.revision
}

export async function readBookPage(pdfId: string, pdf: PDFDocumentProxy, pageNumber: number): Promise<string> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages) return ''
  try {
    const revision = await activeRevision(pdfId, pdf)
    if (revision) {
      const saved = await getBookPage(pdfId, revision, pageNumber)
      if (saved) return saved.text
    }
  } catch (error) {
    console.warn('Book cache unavailable, reading the PDF directly', error)
  }
  return extractText(pdf, pageNumber)
}

function cosine(a: Float32Array, b: number[]) {
  let dot = 0, aa = 0, bb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    aa += a[i] * a[i]
    bb += b[i] * b[i]
  }
  return aa && bb ? Math.max(0, dot / Math.sqrt(aa * bb)) : 0
}

export function rankPassages(pages: BookPage[], query: string, currentPage: number, vector?: number[]) {
  const lowerQuery = query.toLowerCase()
  const terms = typeof Intl.Segmenter === 'function'
    ? [...new Set(Array.from(new Intl.Segmenter('ja', { granularity: 'word' }).segment(lowerQuery))
      .filter(token => token.isWordLike).map(token => token.segment))]
    : lowerQuery.split(/\s+/).filter(Boolean)
  const results: { pageNumber: number; text: string; score: number }[] = []
  for (const page of pages) {
    let best = 0, text = ''
    for (const passage of page.passages) {
      const excerpt = page.text.slice(passage.start, passage.end)
      const lower = excerpt.toLowerCase()
      const lexical = terms.filter(term => lower.includes(term)).length / (terms.length || 1)
      const semantic = vector && passage.vector ? cosine(passage.vector, vector) : 0
      const score = 0.8 * semantic + 0.2 * lexical
      if (score > best) { best = score; text = excerpt }
    }
    if (best) results.push({ pageNumber: page.pageNumber, text, score: best + (page.pageNumber === currentPage ? 0.035 : 0) })
  }
  return results.sort((a, b) => b.score - a.score).slice(0, REVIEW_LIMITS.pages)
    .map(({ pageNumber, text }) => ({ pageNumber, text }))
}

export async function searchBook(
  pdfId: string, pdf: PDFDocumentProxy, query: string, currentPage: number, maxPage: number, signal?: AbortSignal,
  embed?: Embed,
): Promise<{ pageNumber: number; text: string }[]> {
  if (!query.trim() || !Number.isInteger(maxPage) || maxPage < 1) return []
  const limit = Math.min(maxPage, pdf.numPages)
  let pages: BookPage[] = []
  try {
    const revision = await activeRevision(pdfId, pdf)
    if (revision) pages = await getBookPages(pdfId, revision, limit)
  } catch (error) {
    console.warn('Book index unavailable, searching the current page', error)
  }
  signal?.throwIfAborted()
  if (Number.isInteger(currentPage) && currentPage >= 1 && currentPage <= limit &&
      !pages.some(page => page.pageNumber === currentPage)) {
    const text = await extractText(pdf, currentPage)
    pages.push({ pdfId, revision: '', pageNumber: currentPage, text, passages: splitPassages(text) })
  }
  let vector: number[] | undefined
  if (embed && pages.some(page => page.passages.some(passage => passage.vector))) {
    try {
      signal?.throwIfAborted()
      const [result] = await embed([query.slice(0, REVIEW_LIMITS.query)], signal)
      if (validVector(result)) vector = result
    } catch (error) {
      signal?.throwIfAborted()
      console.warn('Embedding unavailable, using text search', error)
    }
  }
  signal?.throwIfAborted()
  return rankPassages(pages, query, currentPage, vector)
}
