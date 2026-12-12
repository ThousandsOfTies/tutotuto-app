import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeReviewScope, runReview, type ReviewPorts } from '../src/book/review'
import { REVIEW_LIMITS, type ReviewContext, type ReviewRequest } from '../shared/reviewProtocol'

const scope = { currentPage: 3, totalPages: 6, includeLaterPages: false, allowImages: true }
const search = { name: 'search_book', query: 'ch. 2' } as const
const image = { name: 'read_page_image', pageNumber: 2 } as const
const jpeg = 'data:image/jpeg;base64,/9j/'
const success = { success: true, pdfContextComplete: true }
const unexpected = async (): Promise<never> => { throw new Error('Unexpected local read') }

function fixture(requests: ReviewRequest[], overrides: Partial<ReviewPorts> = {}) {
  const contexts: ReviewContext[] = []
  const actions: string[] = []
  const controller = new AbortController()
  const ports: ReviewPorts = {
    send: async context => {
      const request = requests[contexts.length]
      contexts.push(context)
      return request ? { status: 'needs-context', request, continuation: 'ticket-' + contexts.length } : success
    },
    onRequest: action => actions.push(action),
    search: unexpected, text: unexpected, image: unexpected,
    ...overrides,
  }
  return { run: (permission = scope) => runReview(permission, ports, controller.signal), contexts, actions, controller }
}

test('the original selection sets the page boundary, including for reversed two-page views', () => {
  const options = { enabled: true, includeLaterPages: false, allowImages: false }
  assert.deepEqual(makeReviewScope([12, 10, 12], 24, options), {
    currentPage: 12, sourcePageNumbers: [12, 10], totalPages: 24, allowImages: false, includeLaterPages: false,
  })
  assert.throws(() => makeReviewScope([], 24, options))
  assert.throws(() => makeReviewScope([1, 25], 24, options))
  assert.throws(() => makeReviewScope([1], 24, { ...options, enabled: false }))
})

test('the first submission contains no PDF data, and a complete review never triggers a read', async () => {
  const { run, contexts, actions } = fixture([])
  assert.deepEqual(await run(), { response: success, references: [] })
  assert.deepEqual(JSON.parse(JSON.stringify(contexts)), [{ scope, history: [] }])
  assert.deepEqual(actions, [])
})

test('text search precedes the requested image and only page numbers reach the UI', async () => {
  const reads: unknown[] = []
  const { run, contexts } = fixture([search, image], {
    search: async (...args) => {
      reads.push(args)
      return [{ pageNumber: 4, text: 'later' }, { pageNumber: 2, text: 'diagram' }, { pageNumber: 2, text: 'duplicate' }]
    },
    image: async number => { reads.push(number); return jpeg },
  })
  const result = await run()
  assert.deepEqual(reads, [['ch. 2', 3, 3], 2])
  assert.deepEqual(contexts[1].history, [{ request: search, pages: [{ pageNumber: 2, text: 'diagram' }] }])
  assert.equal(contexts[2].continuation, 'ticket-2')
  assert.deepEqual(contexts[2].history[1].pages, [{ pageNumber: 2, imageData: jpeg }])
  assert.deepEqual(result.references, [{ type: 'search_book', pages: [2] }, { type: 'read_page_image', pages: [2] }])
})

test('a missing text layer still allows an approved image, and failed reads stay empty', async () => {
  const { run, contexts } = fixture([{ name: 'read_book_pages', pageNumbers: [1, 2] }, image], {
    text: async number => { if (number === 1) throw new Error('page unavailable'); return '' },
    image: async () => jpeg,
  })
  await run()
  assert.deepEqual(contexts[1].history[0].pages, [])
  assert.equal(contexts[2].history[1].pages.length, 1)
})

test('the browser blocks invalid requests before opening pages', async () => {
  for (const request of [
    { name: 'read_book_pages', pageNumbers: [0] }, { name: 'read_book_pages', pageNumbers: [1, 1] },
    { name: 'read_book_pages', pageNumbers: [2, 4] }, { name: 'read_page_image', pageNumber: 4 },
    { name: 'open_url' }, { name: 'search_book', query: ' ' }, { name: 'read_page_image', pageNumber: 0.5 },
  ]) {
    const { run, actions } = fixture([search, request as ReviewRequest])
    await assert.rejects(run())
    assert.deepEqual(actions, ['search_book'])
  }
  await assert.rejects(fixture([image]).run())
  await assert.rejects(fixture([search, image]).run({ ...scope, allowImages: false }))
  await assert.rejects(fixture([search, image, image]).run())
  await assert.rejects(fixture([search, search, search]).run())
  await assert.rejects(fixture([search, search, image, search]).run())
})

test('later pages require permission, and text length and image sizes are bounded', async () => {
  const { run, contexts } = fixture([{ name: 'read_book_pages', pageNumbers: [6] }, image], {
    text: async () => 'x'.repeat(5000),
    image: async () => jpeg + 'x'.repeat(REVIEW_LIMITS.imageBytes * 2),
  })
  await run({ ...scope, includeLaterPages: true })
  assert.deepEqual(contexts[1].history[0].pages, [{ pageNumber: 6, text: 'x'.repeat(REVIEW_LIMITS.characters) }])
  assert.deepEqual(contexts[2].history[1].pages, [])
})

test('leaving a PDF prevents any further page uploads', async () => {
  const { run, controller, contexts } = fixture([search], {
    search: async () => { controller.abort(); return [{ pageNumber: 2, text: 'do not upload' }] },
  })
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(contexts.length, 1)
})

test('a response from an outdated API cannot silently count as a PDF-assisted review', async () => {
  await assert.rejects(fixture([], { send: async () => ({ success: true, result: {} }) }).run())
})
