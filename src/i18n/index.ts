import { useTranslation } from 'react-i18next'
import i18n, { i18nReady as commonI18nReady } from '@home-teacher/common/i18n/index'
import ja from './locales/ja.json'
import en from './locales/en.json'

// Share the language menu while keeping app-specific wording in its own namespace.
export const i18nReady = commonI18nReady.then(() => {
  i18n.addResourceBundle('ja', 'tutotuto', ja)
  i18n.addResourceBundle('en', 'tutotuto', en)
  // These dialogs are shared, but which PDF data is sent depends on the app.
  for (const [language, { dataUse }] of Object.entries({ ja, en })) {
    i18n.addResourceBundle(language, 'translation', { legal: {
      contact: { storageAnswer: dataUse.storageAnswer },
      privacy: { localData: dataUse.localData, aiDescription: dataUse.aiDescription },
    } }, true, true)
  }
})

export function useAppTranslation() {
  return useTranslation('tutotuto')
}

export default i18n
