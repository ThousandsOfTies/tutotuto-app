import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { deleteDB, openDB } from 'idb'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { buildBookIndex, readBookPage, searchBook, splitPassages } from '../src/book/bookIndex'
import { getBookPages, getIndexSummary, observeLibraryReset, removeDeletedBookIndexes, revisionOf, saveIndex } from '../src/book/bookStorage'

function documentWith(text: string[], onRead: (page: number) => void = () => {}) {
  return {
    numPages: text.length,
    getData: async () => new TextEncoder().encode(text.join('|')),
    getPage: async (number: number) => {
      onRead(number)
      return { getTextContent: async () => ({ items: [{ str: text[number - 1] }] }) }
    },
  } as unknown as PDFDocumentProxy
}

const vector = (dimension = 0) => Array.from({ length: 768 }, (_, i) => Number(i === dimension))
const embed = async (texts: string[]) => texts.map(() => vector())
const signal = () => new AbortController().signal
const ignore = () => {}

test('index storage is separate from the TutoTuto library and other apps on this origin', async () => {
  const library = await openDB('TutoTutoDB', 16, {
    upgrade(db) { db.createObjectStore('pdfFiles', { keyPath: 'id' }) },
  })
  await library.put('pdfFiles', { id: 'worksheet', fileName: 'practice.pdf' })
  await buildBookIndex('worksheet', documentWith(['lesson']), embed, signal(), ignore)
  assert.deepEqual((await indexedDB.databases()).map(db => db.name).sort(), ['TutoTutoBookIndexDB', 'TutoTutoDB'])
  await removeDeletedBookIndexes(async () => new Set())
  assert.equal(library.version, 16)
  assert.deepEqual([...library.objectStoreNames], ['pdfFiles'])
  assert.deepEqual(await library.get('pdfFiles', 'worksheet'), { id: 'worksheet', fileName: 'practice.pdf' })
  library.close()
})

test('reading a page without an index does not start indexing or upload images', async () => {
  const doc = documentWith(['腕の構造', ''])
  assert.equal(await readBookPage('manual', doc, 1), '腕の構造')
  assert.equal(await readBookPage('manual', doc, 3), '')
  assert.deepEqual(await searchBook('manual', doc, '構造', 1, 1, signal(), assert.fail),
    [{ pageNumber: 1, text: '腕の構造' }])
  assert.equal(await getIndexSummary('manual'), undefined)
  assert.equal(await buildBookIndex('blank', documentWith(['', '  ']), assert.fail, signal(), ignore), 'empty')
})

test('resumes a stopped batch without rereading pages or resending completed embeddings', async () => {
  const reads: number[] = []
  const texts = Array.from({ length: 10 }, (_, i) => 'drawing ' + i)
  const doc = documentWith(texts, page => reads.push(page))
  const controller = new AbortController()
  const batches: string[][] = []
  const status = await buildBookIndex('pause', doc, async batch => {
    batches.push(batch)
    controller.abort()
    return embed(batch)
  }, controller.signal, ignore)
  assert.equal(status, 'partial')
  assert.equal((await getIndexSummary('pause'))?.status, 'partial')
  assert.deepEqual(batches, [texts.slice(0, 8)])
  assert.equal(await buildBookIndex('pause', doc, async batch => {
    batches.push(batch)
    return embed(batch)
  }, signal(), ignore), 'complete')
  assert.deepEqual(batches.flat(), texts)
  assert.equal(await readBookPage('pause', doc, 5), texts[4])
  assert.equal(reads.length, 10)
})

test('a failed page or invalid embedding is retryable, never counted as complete', async () => {
  let fail = true
  const reads: number[] = []
  const doc = documentWith(['a', 'b'], page => {
    reads.push(page)
    if (fail && page === 2) throw new Error('PDF page failed')
  })
  await assert.rejects(buildBookIndex('retry', doc, embed, signal(), ignore), /PDF page failed/)
  assert.equal((await getIndexSummary('retry'))?.status, 'failed')
  fail = false
  await assert.rejects(buildBookIndex('retry', doc, async () => [[1], [2]], signal(), ignore))
  assert.equal((await getIndexSummary('retry'))?.status, 'failed')
  assert.equal(await buildBookIndex('retry', doc, embed, signal(), ignore), 'complete')
  assert.deepEqual(reads, [1, 2, 2])
})

test('only allowed pages are searched, with semantic ranking and a lexical fallback', async () => {
  const doc = documentWith(['shape and light', 'a pose', 'future page'])
  await buildBookIndex('limit', doc, async () => [vector(0), vector(1), vector(1)], signal(), ignore)
  const similar = async () => [vector(1)]
  assert.deepEqual(await searchBook('limit', doc, 'gesture', 2, 2, signal(), similar),
    [{ pageNumber: 2, text: 'a pose' }])
  assert.deepEqual((await searchBook('limit', doc, 'gesture', 2, 3, signal(), similar)).map(hit => hit.pageNumber), [2, 3])
  assert.deepEqual(await searchBook('limit', doc, 'light', 2, 2, signal(), async () => []),
    [{ pageNumber: 1, text: 'shape and light' }])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(searchBook('limit', doc, 'light', 2, 2, controller.signal, assert.fail), { name: 'AbortError' })
})

test('a same-ID, same-size PDF edit cannot reuse old text or vectors', async () => {
  const original = documentWith(['old'])
  const edited = documentWith(['new'])
  await buildBookIndex('edit', original, embed, signal(), ignore)
  assert.equal(await revisionOf(new Blob(['old'])), await revisionOf(original))
  assert.equal(await readBookPage('edit', edited, 1), 'new')
  assert.deepEqual(await searchBook('edit', edited, 'old', 1, 1, signal(), assert.fail), [])
  await buildBookIndex('edit', edited, embed, signal(), ignore)
  assert.deepEqual(await getBookPages('edit', await revisionOf(original), 1), [])
  assert.equal((await getBookPages('edit', await revisionOf(edited), 1))[0].text, 'new')
})

test('deletion clears the text and status and rejects late writes', async () => {
  const doc = documentWith(['outline'])
  await buildBookIndex('keep', doc, embed, signal(), ignore)
  await buildBookIndex('remove', doc, embed, signal(), ignore)
  const removed = await getIndexSummary('remove')
  await removeDeletedBookIndexes(async () => new Set(['keep']))
  assert.equal((await getIndexSummary('keep'))?.status, 'complete')
  assert.equal(await getIndexSummary('remove'), undefined)
  assert.deepEqual(await getBookPages('remove', removed!.revision, 1), [])
  await assert.rejects(saveIndex(removed!), /index changed/)
})

test('long passages overlap without splitting surrogate pairs', () => {
  const text = 'a'.repeat(1599) + '🎨'.repeat(900)
  const parts = splitPassages(text)
  assert.ok(parts.length > 1)
  for (const [i, { start, end }] of parts.entries()) {
    assert.ok(end - start <= 1600)
    assert.ok(text.slice(start, end).isWellFormed())
    if (i) assert.ok(parts[i - 1].end > start)
  }
  assert.equal(parts.at(-1)?.end, text.length)
})

test('deleting main storage triggers cleanup without blocking database deletion', async () => {
  const name = 'temporary-test-library'
  const library = await openDB(name, 1)
  let resets = 0
  const stop = observeLibraryReset(name, () => { resets++ })
  library.close()
  await deleteDB(name, { blocked: () => assert.fail('The observer blocked the database reset') })
  stop()
  assert.equal(resets, 1)
})
