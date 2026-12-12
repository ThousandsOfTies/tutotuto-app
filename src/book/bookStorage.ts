import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { PDFDocumentProxy } from 'pdfjs-dist'

export type BookStatus = 'none' | 'empty' | 'unknown' | 'partial' | 'complete' | 'failed' | 'unavailable' | 'loading'

export interface BookPage {
  pdfId: string
  revision: string
  pageNumber: number
  text: string
  passages: { start: number; end: number; vector?: Float32Array }[]
}

export interface IndexSummary {
  pdfId: string
  revision: string
  status: 'partial' | 'complete' | 'empty' | 'failed'
}

interface BookDB extends DBSchema {
  books: { key: string; value: IndexSummary }
  pages: { key: [string, string, number]; value: BookPage }
}

let connection: Promise<IDBPDatabase<BookDB>> | undefined
function database() {
  return connection ??= openDB<BookDB>('TutoTutoBookIndexDB', 1, {
    upgrade(db) {
      db.createObjectStore('books', { keyPath: 'pdfId' })
      db.createObjectStore('pages', { keyPath: ['pdfId', 'revision', 'pageNumber'] })
    },
    blocking(_old, _next, event) {
      const db = event.target as IDBDatabase
      db.close()
      connection = undefined
    },
    terminated() { connection = undefined },
  }).catch(error => {
    connection = undefined
    throw error
  })
}

// Editing pages can preserve the PDF ID, page count and even the PDF trailer ID.
// Check the actual bytes once per open document. Serialize thumbnail checks to
// avoid loading all indexed PDFs into memory at once.
const revisions = new WeakMap<Blob | PDFDocumentProxy, Promise<string>>()
let thumbnailQueue = Promise.resolve()
export function revisionOf(source: Blob | PDFDocumentProxy): Promise<string> {
  const cached = revisions.get(source)
  if (cached) return cached
  const compute = async () => {
    const bytes = source instanceof Blob ? await source.arrayBuffer() : await source.getData()
    const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
    return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
  }
  const pending = source instanceof Blob ? thumbnailQueue.then(compute) : compute()
  if (source instanceof Blob) thumbnailQueue = pending.then(() => {}, () => {})
  revisions.set(source, pending)
  void pending.catch(() => revisions.delete(source))
  return pending
}

function pageRange(pdfId: string, revision: string, maxPage = Number.MAX_SAFE_INTEGER) {
  return IDBKeyRange.bound([pdfId, revision, 1], [pdfId, revision, maxPage])
}

export async function getIndexSummary(pdfId: string) {
  return (await database()).get('books', pdfId)
}

export async function getBookPage(pdfId: string, revision: string, number: number) {
  return (await database()).get('pages', [pdfId, revision, number])
}

export async function getBookPages(pdfId: string, revision: string, maxPage: number) {
  return (await database()).getAll('pages', pageRange(pdfId, revision, maxPage))
}

export async function beginIndex(pdfId: string, revision: string) {
  const tx = (await database()).transaction(['books', 'pages'], 'readwrite')
  const previous = await tx.objectStore('books').get(pdfId)
  if (previous && previous.revision !== revision) {
    await tx.objectStore('pages').delete(pageRange(pdfId, previous.revision))
  }
  await tx.objectStore('books').put({ pdfId, revision, status: 'partial' })
  await tx.done
}

// A late embedding result must never recreate an index removed by another tab.
export async function saveIndex(summary: IndexSummary, pages: BookPage[] = []) {
  const tx = (await database()).transaction(['books', 'pages'], 'readwrite')
  const current = await tx.objectStore('books').get(summary.pdfId)
  if (current?.revision !== summary.revision) throw new Error('Book index changed')
  await Promise.all([
    ...pages.map(page => tx.objectStore('pages').put(page)),
    tx.objectStore('books').put(summary),
    tx.done,
  ])
}

export async function removeIndex({ pdfId, revision }: IndexSummary) {
  const tx = (await database()).transaction(['books', 'pages'], 'readwrite')
  if ((await tx.objectStore('books').get(pdfId))?.revision === revision) {
    await tx.objectStore('books').delete(pdfId)
    await tx.objectStore('pages').delete(pageRange(pdfId, revision))
  }
  await tx.done
}

export async function removeDeletedBookIndexes(loadIds: () => Promise<Set<string>>) {
  const indexes = await (await database()).getAll('books')
  if (!indexes.length) return
  const ids = await loadIds()
  for (const index of indexes) {
    if (!ids.has(index.pdfId)) await removeIndex(index)
  }
}

// "Clear all storage" runs on the management tab, where no PDF rows are
// mounted. Release this read-only observer immediately on a database reset,
// then recheck actual IDs (the reset might have been blocked in another tab).
export function observeLibraryReset(name: string, recheck: () => void) {
  let active = true
  let db: IDBDatabase | undefined
  let request: IDBOpenDBRequest
  try {
    request = indexedDB.open(name)
  } catch (error) {
    // Some browser privacy settings disallow storage even on a valid origin.
    console.warn('Could not watch the PDF library for resets', error)
    return
  }
  request.onupgradeneeded = () => request.transaction?.abort() // Only the shared library can create it.
  request.onsuccess = () => {
    db = request.result
    if (!active) return db.close()
    db.onversionchange = event => {
      db?.close()
      if (event.newVersion === null) recheck()
    }
  }
  return () => {
    active = false
    db?.close()
  }
}
