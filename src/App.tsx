import { useAppTranslation } from './i18n'
import { useState, useEffect } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import AdminPanel from '@home-teacher/common/components/admin/AdminPanel'
import StudyPanel from './components/study/StudyPanel'
import PDFEditorPanel from '@home-teacher/common/components/admin/PDFEditorLoader'
import { DB_NAME, getAllPDFRecords, type PDFFileRecord } from '@home-teacher/common/utils/indexedDB'
import { useAppInitializer } from '@home-teacher/common/hooks/useAppInitializer'
import { ensureStarterMaterial, getStarterMaterialSetup, saveStarterLanguage, type StarterLanguage } from './services/starterMaterial'
import { StarterLanguageChoice } from './components/setup/StarterLanguageChoice'
import { BookCoverThumbnail } from './components/book/BookCoverThumbnail'
import { BookIndexSettings } from './components/book/BookIndexSettings'
import { observeLibraryReset, removeDeletedBookIndexes } from './book/bookStorage'

type AppView = 'admin' | 'viewer' | 'editor' | 'index'

// The shared library owns the PDF list. Check actual stored IDs after a row
// disappears, coalescing navigation and list refreshes into a single check.
let cleanupTimer: number | undefined
function scheduleIndexCleanup() {
  window.clearTimeout(cleanupTimer)
  cleanupTimer = window.setTimeout(() => {
    void removeDeletedBookIndexes(async () => new Set((await getAllPDFRecords()).map(pdf => pdf.id)))
      .catch(error => console.warn('Could not clean up removed PDF indexes', error))
  }, 0)
}

function LibraryCover({ record }: { record: PDFFileRecord }) {
  useEffect(() => scheduleIndexCleanup, [])
  return <BookCoverThumbnail record={record} />
}

function App() {
  const { t: appT, i18n } = useAppTranslation()
  const [currentView, setCurrentView] = useState<AppView>('admin')
  const [selectedPDF, setSelectedPDF] = useState<PDFFileRecord | null>(null)
  const [starterMaterialReady, setStarterMaterialReady] = useState(false)
  const [needsStarterLanguage, setNeedsStarterLanguage] = useState(false)
  const [choosingStarterLanguage, setChoosingStarterLanguage] = useState(false)

  // Initialization Hook
  const { isInitialized, initialView, initialPDF, settingsVersion } = useAppInitializer()

  useEffect(() => {
    if (!starterMaterialReady || currentView !== 'admin') return
    scheduleIndexCleanup()
    return observeLibraryReset(DB_NAME, scheduleIndexCleanup)
  }, [currentView, starterMaterialReady])

  useEffect(() => {
    if (!isInitialized) return
    let active = true
    const initializeStarterMaterial = async () => {
      const setup = await getStarterMaterialSetup()
      if (!active) return
      if (setup.status === 'choose-language') {
        setNeedsStarterLanguage(true)
        return
      }
      if (setup.status === 'ready') {
        await ensureStarterMaterial(setup.language,
          i18n.t('starterMaterial.fileName', { ns: 'tutotuto', lng: setup.language }))
      }
      if (active) setStarterMaterialReady(true)
    }
    void initializeStarterMaterial()
      .catch(error => {
        console.warn('Starter material initialization skipped:', error)
        if (active) setStarterMaterialReady(true)
      })
    return () => { active = false }
  }, [isInitialized, i18n])

  const handleStarterLanguage = async (language: StarterLanguage) => {
    if (choosingStarterLanguage) return
    setChoosingStarterLanguage(true)
    try {
      await saveStarterLanguage(language)
      await i18n.changeLanguage(language)
      try { localStorage.setItem('language', language) }
      catch (error) { console.warn('Language preference could not be saved:', error) }
      await ensureStarterMaterial(language,
        i18n.t('starterMaterial.fileName', { ns: 'tutotuto', lng: language }))
    } catch (error) {
      console.warn('Starter material initialization skipped:', error)
    } finally {
      setStarterMaterialReady(true)
      setNeedsStarterLanguage(false)
      setChoosingStarterLanguage(false)
    }
  }

  // 公開済みのversion.jsonとビルド時のコミットIDを比較し、長時間開いたままの
  // クライアントにも明示的な更新を促す。
  const [manualUpdate, setManualUpdate] = useState(false)
  const currentHash = (import.meta as any).env.VITE_APP_COMMIT_HASH || 'unknown'

  useEffect(() => {
    if (!isInitialized || currentHash === 'unknown') return

    let disposed = false

    const checkVersion = async () => {
      try {
        const response = await fetch(
          `${import.meta.env.BASE_URL}version.json?v=${Date.now()}`,
          { cache: 'no-store' }
        )
        if (!response.ok) return

        const version = await response.json() as { commit?: string }
        if (!disposed && version.commit && version.commit !== currentHash) {
          console.log(`✨ New version detected: ${version.commit}`)
          setManualUpdate(true)
        }
      } catch (error) {
        // オフライン時などはPWAの通常動作を妨げない。
        console.debug('Version check skipped:', error)
      }
    }

    void checkVersion()
    const interval = window.setInterval(checkVersion, 30 * 60 * 1000)

    return () => {
      disposed = true
      window.clearInterval(interval)
    }
  }, [isInitialized, currentHash])

  // Sync initial state from hook
  useEffect(() => {
    if (isInitialized) {
      if (initialView !== 'admin' && initialPDF) {
        setSelectedPDF(initialPDF)
        setCurrentView(initialView)
      }
    }
  }, [isInitialized, initialView, initialPDF])


  // PWA update handling
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegistered(r) {
      console.log('SW Registered [v0.2.7]:', r)
      // 起動時に更新チェックを明示的に行う
      if (r) {
        // 定期チェック (10分ごと)
        setInterval(async () => {
          console.log('Checking for sw update...')
          try {
            await r.update()
          } catch (e) {
            console.error('SW update check failed:', e)
          }
        }, 10 * 60 * 1000)

        // 初回チェック
        console.log('Running initial SW update check...')
        r.update().then(() => console.log('Initial SW update check completed')).catch(e => console.error('Initial SW update check failed:', e))
      }
    },
    onRegisterError(error) {
      console.log('SW registration error', error)
    },
  })

  const handleSelectPDF = (record: PDFFileRecord) => {
    setSelectedPDF(record)
    setCurrentView('viewer')
  }

  const handleEditPDF = (record: PDFFileRecord) => {
    setSelectedPDF(record)
    setCurrentView('editor')
  }

  const handleBackToAdmin = () => {
    setCurrentView('admin')
    setSelectedPDF(null)
  }

  const handleUpdate = () => {
    console.log('🔄 Updating Service Worker...')
    updateServiceWorker(true)
  }

  if (!isInitialized || !starterMaterialReady) {
    if (isInitialized && needsStarterLanguage) {
      return <StarterLanguageChoice onSelect={handleStarterLanguage} busy={choosingStarterLanguage} />
    }
    return <div className="loading-screen" style={{
      display: 'flex',
      justifyContent: 'center',
      alignItems: 'center',
      height: '100vh',
      fontSize: '1.5rem',
      color: '#3498db'
    }}>{appT('app.loading')}</div>
  }

  return (
    <div className="app">
      {currentView === 'admin' ? (
        <AdminPanel
          billingVariant="tutotuto"
          key={`admin-${settingsVersion}`}
          onSelectPDF={handleSelectPDF}
          onEditPDF={handleEditPDF}
          hasUpdate={needRefresh || manualUpdate}
          onUpdate={handleUpdate}
          studyTabLabel={appT('app.studyTab')}
          checkPDFTextOnImport
          renderPDFThumbnail={record => <LibraryCover record={record} />}
        />
      ) : currentView === 'viewer' && selectedPDF ? (
        <StudyPanel
          key={`study-${settingsVersion}-${selectedPDF.id}`}
          pdfRecord={selectedPDF}
          pdfId={selectedPDF.id}
          onBack={handleBackToAdmin}
          onOpenSettings={() => setCurrentView('index')}
        />
      ) : (currentView === 'editor' || currentView === 'index') && selectedPDF ? (
        <PDFEditorPanel
          key={`editor-${settingsVersion}-${selectedPDF.id}`}
          pdfRecord={selectedPDF}
          pdfId={selectedPDF.id}
          onBack={handleBackToAdmin}
          renderAdditionalSettings={({ pdfDoc }) => (
            <BookIndexSettings record={selectedPDF} pdfDoc={pdfDoc} initiallyOpen={currentView === 'index'} />
          )}
        />
      ) : (
        <div>{appT('app.noPDF')}</div>
      )}
    </div>
  )
}

export default App
