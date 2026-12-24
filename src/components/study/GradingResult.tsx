import { useAppTranslation } from '../../i18n'
import { ReviewSources } from './ReviewAccess'
import type { ReferenceUse } from '../../book/review'
import { useTranslation } from 'react-i18next'
import { lazy, Suspense, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { GradingResponseResult } from '@home-teacher/common/services/api'
import type { PDFStudyFollowUp, SNSLinkRecord } from '@home-teacher/common/utils/indexedDB'
// import { getSNSIcon } from '@home-teacher/common/constants/sns'
import './GradingResult.css'

const QuestionAnswer = lazy(() => import('./QuestionAnswer'))

interface GradingResultProps {
  references?: ReferenceUse[]
  onOpenPage: (page: number) => void
  result: GradingResponseResult | null
  snsLinks?: SNSLinkRecord[]
  timeLimitMinutes?: number
  modelName?: string | null
  responseTime?: number | null
  pdfId?: string
  focusRegion?: PDFStudyFollowUp['region']
  studyMarkers?: ReactNode | ((viewportRef: RefObject<HTMLDivElement>) => ReactNode)
}

const GradingResult = ({ result, snsLinks = [], timeLimitMinutes = 30, modelName, responseTime, pdfId, studyMarkers,
  references, onOpenPage, focusRegion }: GradingResultProps) => {
  const viewportRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const { t } = useTranslation()
  const { t: appT } = useAppTranslation()

  const validProblems = result?.problems?.filter(problem =>
    problem.problemNumber !== null && problem.isCorrect !== null
  ) || []
  const isQuestionResponse = result?.pageType === 'follow-up-question'

  // The result reflows in a narrower pane. Locate the selected passage in the
  // same normalized coordinates used by the saved marker, including lazy math.
  useLayoutEffect(() => {
    const content = contentRef.current
    const inner = innerRef.current
    if (!focusRegion || !content || !inner) return
    let center = focusRegion.y + focusRegion.height / 2
    const offset = () => inner.getBoundingClientRect().top - content.getBoundingClientRect().top
    const align = () => {
      if (!inner.clientHeight || !content.clientHeight) return
      content.scrollTop += offset() + inner.clientHeight * center - content.clientHeight / 2
    }
    const remember = () => {
      if (inner.clientHeight > content.clientHeight && content.clientHeight) {
        center = (content.clientHeight / 2 - offset()) / inner.clientHeight
      }
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(inner)
    content.addEventListener('scroll', remember)
    return () => {
      observer.disconnect()
      content.removeEventListener('scroll', remember)
    }
  }, [focusRegion])

  const openSNSSelectionPage = () => {
    const returnUrlString = pdfId ? `./?pdfId=${encodeURIComponent(pdfId)}` : './'
    const manageUrl = `manage.html?v=${Date.now()}&returnUrl=${encodeURIComponent(returnUrlString)}`
    window.location.replace(manageUrl)
  }

  return (
    <div className="grading-result-content" ref={viewportRef}>
      <div className="result-content" ref={contentRef}>
        <div className="result-inner" ref={innerRef}>
          {isQuestionResponse ? (
            <div className="question-response">
              <h3>{appT('answer.title')}</h3>
              <Suspense fallback={<p>{appT('answer.loading')}</p>}>
                <QuestionAnswer text={result?.overallComment || result?.rawResponse || ''} />
              </Suspense>
            </div>
          ) : result && validProblems.length > 0 ? (
            <div className="problems-list">
              {validProblems.map((problem, index) => (
                <div key={index} className={`problem-item ${problem.isCorrect ? 'correct' : 'incorrect'}`}>
                  <div className="problem-header">
                    <span className="result-icon">{problem.isCorrect ? '⭕' : '❌'}</span>
                    <h3>{problem.problemNumber || `${t('gradingResult.problem')} ${index + 1}`}</h3>
                  </div>

                  {problem.problemText && <div className="problem-text">{problem.problemText}</div>}

                  {problem.studentAnswer && (
                    <div className="student-answer">
                      <strong>{t('gradingResult.yourAnswer')}</strong> {problem.studentAnswer}
                    </div>
                  )}

                  {!problem.isCorrect && problem.correctAnswer && (
                    <div className="correct-answer">
                      <strong>{t('gradingResult.correctAnswer')}</strong> {problem.correctAnswer}
                    </div>
                  )}

                  {problem.feedback && (
                    <div className="feedback">
                      <strong>{t('gradingResult.feedback')}</strong>
                      <p>{problem.feedback}</p>
                    </div>
                  )}

                  {problem.explanation && (
                    <div className="explanation">
                      <strong>{t('gradingResult.explanation')}</strong>
                      <p>{problem.explanation}</p>
                      {problem.explanationSvg && (
                        <div className="explanation-svg-container" dangerouslySetInnerHTML={{ __html: problem.explanationSvg }} />
                      )}
                    </div>
                  )}

                  <div className="grading-source" style={{
                    backgroundColor: problem.gradingSource === 'db' ? '#e8f5e9' : '#fff3e0'
                  }}>
                    <strong>{t('gradingResult.gradingSource')}</strong>{' '}
                    {problem.gradingSource === 'db' ? (
                      <span style={{ color: '#2e7d32' }}>
                        {t('gradingResult.sourceDb')}
                        {problem.dbMatchedAnswer && (
                          <span style={{ display: 'block', marginTop: '4px', fontSize: '11px' }}>
                            {t('gradingResult.problemPage')}: {problem.dbMatchedAnswer.problemPageNumber ?? appT('answer.unknownPage')},
                            {t('gradingResult.registeredAnswer')}: {problem.dbMatchedAnswer.correctAnswer}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span style={{ color: '#e65100' }}>{t('gradingResult.sourceAi')}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="raw-response">
              <p>{result?.overallComment || result?.rawResponse}</p>
            </div>
          )}

          {result?.overallComment && validProblems.length > 0 && (
            <div className="overall-comment">
              <h3>{t('gradingResult.overallComment')}</h3>
              <p>{result.overallComment}</p>
            </div>
          )}

          {!isQuestionResponse && snsLinks.length > 0 && (
            <div className="sns-links-section">
              <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#2c3e50', marginBottom: '12px', textAlign: 'center' }}>{appT('answer.enjoy')}</h3>
              <button
                onClick={openSNSSelectionPage}
                style={{
                  width: '100%', padding: '20px', fontSize: '18px', fontWeight: 'bold',
                  background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
                  color: 'white', border: 'none', borderRadius: '16px', cursor: 'pointer',
                  transition: 'all 0.2s ease', boxShadow: '0 4px 12px rgba(102, 126, 234, 0.3)'
                }}
              >
                {t('gradingResult.viewSns')}
              </button>
            </div>
          )}
          {typeof studyMarkers === 'function' ? studyMarkers(viewportRef) : studyMarkers}
        </div>
        {references && <ReviewSources references={references} onOpenPage={onOpenPage} />}
      </div>

      <div className="model-info-footer">
        <div className="model-info-text">
          {modelName && responseTime != null
            ? `${modelName} (${responseTime}s)`
            : modelName || (responseTime != null ? `${responseTime}s` : '')}
        </div>
      </div>
    </div>
  )
}

export default GradingResult
