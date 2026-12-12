import { useRef } from 'react'
import { FiBookOpen } from 'react-icons/fi'
import { useAppTranslation } from '../../i18n'
import type { ReferenceOptions, ReferenceUse } from '../../book/review'
import './ReviewAccess.css'

export function ReviewAccess({ options, onChange, currentPage, onOpenSettings, disabled }: {
  options: ReferenceOptions
  onChange: (options: ReferenceOptions) => void
  currentPage?: number
  onOpenSettings?: () => void
  disabled: boolean
}) {
  const { t } = useAppTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" className="review-access-toggle" disabled={disabled}
      aria-pressed={options.enabled} aria-haspopup="dialog" title={t('references.title')}
      aria-label={t('references.button')} onClick={() => dialog.current?.showModal()}>
      <FiBookOpen aria-hidden="true" /><span>{t('references.button')}</span>
    </button>
    <dialog className="review-access" ref={dialog} aria-labelledby="review-access-title">
      <h2 id="review-access-title">{t('references.title')}</h2>
      <p>{t('references.summary')}</p>
      <label>
        <input type="checkbox" checked={options.enabled}
          onChange={e => onChange({ enabled: e.target.checked, allowImages: false, includeLaterPages: false })} />
        {t('references.text')}
      </label>
      <p>{options.includeLaterPages ? t('references.allPages') : currentPage
        ? t('references.scope', { page: currentPage }) : t('references.beforeSelection')} {t('references.searchHint')}</p>
      <fieldset disabled={!options.enabled}>
        <label>
          <input type="checkbox" checked={options.includeLaterPages}
            onChange={e => onChange({ ...options, includeLaterPages: e.target.checked })} />
          {t('references.later')}
        </label>
        <label>
          <input type="checkbox" checked={options.allowImages}
            onChange={e => onChange({ ...options, allowImages: e.target.checked })} />
          {t('references.images')}
        </label>
        <p>{t('references.imageInfo')}</p>
      </fieldset>
      <footer>
        {onOpenSettings && <button type="button" onClick={onOpenSettings}>{t('references.openSettings')}</button>}
        <button type="button" onClick={() => dialog.current?.close()}>{t('references.done')}</button>
      </footer>
    </dialog>
  </>
}

export function ReviewSources({ references, onOpenPage }: {
  references: ReferenceUse[]
  onOpenPage: (page: number) => void
}) {
  const { t } = useAppTranslation()
  if (!references.length) return null
  const rows = [false, true].map(images => ({
    label: t(images ? 'references.imagePages' : 'references.textPages'),
    pages: [...new Set(references.filter(item => (item.type === 'read_page_image') === images).flatMap(item => item.pages))].sort((a, b) => a - b),
  })).filter(row => row.pages.length)
  return <section className="review-sources">
    {!rows.length && <p>{t('references.empty')}</p>}
    {rows.map(({ label, pages }) => <div key={label}>
      <strong>{label}</strong>
      {pages.map(page => <button type="button" key={page} onClick={() => onOpenPage(page)}
        aria-label={t('references.openPage', { page })} title={t('references.openPage', { page })}>
        {page}
      </button>)}
    </div>)}
  </section>
}
