import { useEffect, useState } from 'react'
import { StudyPDFThumbnail } from '@home-teacher/common/components/study/StudyPDFThumbnail'
import type { PDFFileRecord } from '@home-teacher/common/utils/indexedDB'
import { getIndexSummary, removeIndex, revisionOf, type BookStatus } from '../../book/bookStorage'
import { useAppTranslation } from '../../i18n'
import './BookIndex.css'

export function useBookStatus(record: PDFFileRecord) {
  const [status, setStatus] = useState<BookStatus>('loading')
  useEffect(() => {
    let active = true
    const load = async (): Promise<BookStatus> => {
      const saved = await getIndexSummary(record.id)
      if (saved && record.fileData) {
        if (saved.revision === await revisionOf(record.fileData)) return saved.status
        // An editor save replaced the PDF. Its old text and vectors must not
        // be offered as context, even when the page count did not change.
        if (active) await removeIndex(saved)
        return 'unknown'
      }
      if (record.textInspection?.status === 'absent') return 'empty'
      return record.textInspection?.status === 'present' ? 'none' : 'unknown'
    }
    setStatus('loading')
    void load().then(state => { if (active) setStatus(state) })
      .catch(() => { if (active) setStatus('unavailable') })
    return () => { active = false }
  }, [record])
  return [status, setStatus] as const
}

export function BookIndexDot({ status }: { status: BookStatus }) {
  const { t } = useAppTranslation()
  const label = t('book.status', { state: t(`book.${status}`) })
  return <span className="tuto-index-dot" data-state={status} role="img" aria-label={label} title={label} />
}

export function BookCoverThumbnail({ record, size = 'list' }: {
  record: PDFFileRecord
  size?: 'list' | 'toolbar'
}) {
  const [status] = useBookStatus(record)
  return <span className={`tuto-book-cover ${size}`}>
    <StudyPDFThumbnail record={record}><BookIndexDot status={status} /></StudyPDFThumbnail>
  </span>
}
