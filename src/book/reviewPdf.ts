import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { GradingResponseResult } from '@home-teacher/common/services/api'
import { normalizeGradeResponse } from '@home-teacher/common/services/gradingResponse'
import { REVIEW_LIMITS } from '../../shared/reviewProtocol'
import { makeReviewScope, runReview, type ReferenceOptions, type ReviewPorts } from './review'
import { embedBookTexts, postBookRequest } from './client'
import { readBookPage, searchBook } from './bookIndex'

// Only the requested PDF page is rendered. It excludes other answers and app annotations.
export async function renderReferencePage(doc: PDFDocumentProxy, number: number, signal: AbortSignal) {
  const page = await doc.getPage(number)
  signal.throwIfAborted()
  const size = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: 1440 / Math.max(size.width, size.height) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(viewport.width))
  canvas.height = Math.max(1, Math.round(viewport.height))
  const canvasContext = canvas.getContext('2d')
  if (!canvasContext) return null
  const render = page.render({ canvasContext, viewport, background: 'white' })
  const cancel = () => render.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await render.promise
    for (const quality of [0.82, 0.6, 0.4]) {
      const data = canvas.toDataURL('image/jpeg', quality)
      if (data.startsWith('data:image/jpeg;base64,') && (data.length - 23) * 3 / 4 <= REVIEW_LIMITS.imageBytes) return data
    }
    return null
  } finally {
    signal.removeEventListener('abort', cancel)
    canvas.width = canvas.height = 0
  }
}

export async function reviewPdf(
  submission: { croppedImageData: string; language: string; parentResult?: GradingResponseResult; model?: string },
  pdfId: string, pdfDoc: PDFDocumentProxy, sourcePageNumbers: number[], options: ReferenceOptions,
  onRequest: ReviewPorts['onRequest'], signal: AbortSignal,
) {
  const scope = makeReviewScope(sourcePageNumbers, pdfDoc.numPages, options)
  const { croppedImageData, language, parentResult, model } = submission
  const { response, references } = await runReview(scope, {
    send: pdfContext => parentResult
      ? postBookRequest('ask-question', { questionImageData: croppedImageData, parentResult, model, language, pdfContext }, signal)
      : postBookRequest('grade-work', { croppedImageData, model, language, pdfContext }, signal),
    search: (query, page, max) => searchBook(pdfId, pdfDoc, query, page, max, signal, embedBookTexts),
    text: page => readBookPage(pdfId, pdfDoc, page),
    image: page => renderReferencePage(pdfDoc, page, signal),
    onRequest,
  }, signal)
  return { ...normalizeGradeResponse(response), references }
}
