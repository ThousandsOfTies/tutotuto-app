import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PDFFileRecord } from '@home-teacher/common/utils/indexedDB'
import { buildBookIndex, type IndexProgress } from '../../book/bookIndex'
import { embedBookTexts } from '../../book/client'
import { useAppTranslation } from '../../i18n'
import { BookIndexDot, useBookStatus } from './BookCoverThumbnail'

export function BookIndexSettings({ record, pdfDoc, initiallyOpen = false }: {
  record: PDFFileRecord
  pdfDoc: PDFDocumentProxy | null
  initiallyOpen?: boolean
}) {
  const { t } = useAppTranslation()
  const [status, setStatus] = useBookStatus(record)
  const [progress, setProgress] = useState<IndexProgress | null>(null)
  const [error, setError] = useState('')
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => {
    running.current?.abort()
    running.current = null
  }, [])

  const start = async () => {
    if (!pdfDoc || running.current) return
    const controller = new AbortController()
    running.current = controller
    setError('')
    setProgress({ phase: 'reading', done: 0, total: pdfDoc.numPages })
    try {
      const result = await buildBookIndex(record.id, pdfDoc, async (texts, signal) => {
        try {
          return await embedBookTexts(texts, signal)
        } catch (cause) {
          if (!signal?.aborted && cause instanceof Error) setError(cause.message)
          throw cause
        }
      }, controller.signal, update => {
        if (!controller.signal.aborted) setProgress(update)
      })
      if (running.current === controller) setStatus(result)
    } catch (cause) {
      if (running.current === controller && !controller.signal.aborted) {
        console.error('Could not create the book index', cause)
        setStatus('failed')
      }
    } finally {
      if (running.current === controller) {
        running.current = null
        setProgress(null)
      }
    }
  }

  const state = progress ? 'partial' : status
  const canStart = state === 'unknown' || state === 'none' || state === 'partial' || state === 'failed'
  return <details className="tuto-book-settings" open={initiallyOpen}>
    <summary>
      <BookIndexDot status={state} />
      <strong>{t('book.title')}</strong>
      <span role="status">{progress ? t(`book.${progress.phase}`, { done: progress.done, total: progress.total }) : t(`book.${state}`)}</span>
    </summary>
    <div className="tuto-index-body">
      <p>{state === 'empty' ? t('book.noTextHint') : t('book.description')}</p>
      {error && <p role="alert">{error}</p>}
      {progress ? <>
        <progress aria-label={t('book.title')} max={progress.total} value={progress.done} />
        <button type="button" onClick={() => running.current?.abort()}>{t('book.stop')}</button>
        <small>{t('book.leavingStops')}</small>
      </> : canStart && <button type="button" disabled={!pdfDoc} onClick={() => void start()}>
        {state === 'partial' || state === 'failed' ? t('book.resume') : t('book.create')}
      </button>}
    </div>
  </details>
}
