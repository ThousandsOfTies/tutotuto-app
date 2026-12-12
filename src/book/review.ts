import {
  allowedRequest, allowedResult, isRecord, isReviewScope, lastAllowedPage, REVIEW_LIMITS,
  type ReviewScope, type ReviewExchange, type ReviewRequest, type ReviewPage, type ReviewContext,
} from '../../shared/reviewProtocol'
import messages from '../i18n/locales/ja.json'

export interface ReferenceOptions {
  enabled: boolean
  allowImages: boolean
  includeLaterPages: boolean
}

export interface ReferenceUse {
  type: ReviewRequest['name']
  pages: number[]
}

// Freeze the permission boundary at the selected problem, regardless of where
// the student navigates while writing or asking a follow-up.
export function makeReviewScope(sourcePageNumbers: number[], totalPages: number, options: ReferenceOptions): ReviewScope {
  const pages = [...new Set(sourcePageNumbers)]
  const scope = {
    sourcePageNumbers: pages, currentPage: Math.max(...pages), totalPages,
    allowImages: options.allowImages, includeLaterPages: options.includeLaterPages,
  }
  if (!options.enabled || !isReviewScope(scope)) throw new Error(messages.errors.invalidContext)
  return scope
}

export interface ReviewPorts {
  send: (context: ReviewContext) => Promise<unknown>
  search: (query: string, currentPage: number, maxPage: number) => Promise<{ pageNumber: number; text: string }[]>
  text: (page: number) => Promise<string>
  image: (page: number) => Promise<string | null>
  onRequest: (type: ReviewRequest['name']) => void
}

async function collectPages(request: ReviewRequest, scope: ReviewScope, ports: ReviewPorts): Promise<ReviewPage[]> {
  const pages: ReviewPage[] = []
  const add = (page: ReviewPage) => {
    if (pages.length < REVIEW_LIMITS.pages && !pages.some(existing => existing.pageNumber === page.pageNumber) &&
      allowedResult(request, page, scope)) pages.push(page)
  }
  switch (request.name) {
    case 'search_book': {
      const hits = await ports.search(request.query, scope.currentPage, lastAllowedPage(scope))
      for (const { pageNumber, text } of hits) add({ pageNumber, text: text.slice(0, REVIEW_LIMITS.characters) })
      break
    }
    case 'read_book_pages':
      for (const pageNumber of request.pageNumbers) {
        const text = await ports.text(pageNumber).catch(() => '')
        add({ pageNumber, text: text.trim().slice(0, REVIEW_LIMITS.characters) })
      }
      break
    case 'read_page_image': {
      const imageData = await ports.image(request.pageNumber)
      if (imageData) add({ pageNumber: request.pageNumber, imageData })
      break
    }
  }
  return pages
}

export async function runReview(scope: ReviewScope, ports: ReviewPorts, signal: AbortSignal) {
  if (!isReviewScope(scope)) throw new Error(messages.errors.invalidContext)
  const history: ReviewExchange[] = []
  let continuation: string | undefined
  for (;;) {
    signal.throwIfAborted()
    const response = await ports.send({ scope, history: [...history], continuation })
    signal.throwIfAborted()
    if (!isRecord(response)) throw new Error(messages.errors.invalidContext)
    if (response.success === true && response.pdfContextComplete === true) {
      const references: ReferenceUse[] = history.map(({ request, pages }) => ({
        type: request.name, pages: pages.map(page => page.pageNumber),
      }))
      return { response, references }
    }
    if (response.status !== 'needs-context' || typeof response.continuation !== 'string' ||
      !response.continuation || response.continuation.length > 128 || !allowedRequest(response.request, scope, history)) {
      throw new Error(messages.errors.invalidContext)
    }
    const request = response.request
    ports.onRequest(request.name)
    // An unreadable page should not prevent a review of the original submission.
    const pages = await collectPages(request, scope, ports).catch(() => [])
    signal.throwIfAborted()
    history.push({ request, pages })
    continuation = response.continuation
  }
}
