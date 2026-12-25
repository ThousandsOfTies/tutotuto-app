import { memo } from 'react'
import type { GradingResponseResult } from '@home-teacher/common/services/api'

// A small excerpt avoids mounting another Markdown/math renderer in the toolbar.
export const ResultThumbnail = memo(function ResultThumbnail({ result }: { result: GradingResponseResult }) {
  const reply = result.pageType === 'follow-up-question'
  const problems = reply ? [] : result.problems?.filter(p =>
    p.problemNumber !== null && p.isCorrect !== null).slice(0, 3)
  const text = (result.overallComment || result.rawResponse || '').slice(0, 240)
  return (
    <span className="tuto-result-preview" aria-hidden="true">
      <span className="tuto-result-page">
        {problems?.length ? problems.map((problem, index) => (
          <span key={index} className={problem.isCorrect ? 'correct' : 'incorrect'}>
            <strong>{problem.problemNumber || index + 1}</strong>
            {[problem.problemText, problem.studentAnswer, problem.feedback, problem.explanation]
              .filter(Boolean).join(' ').slice(0, 100)}
          </span>
        )) : <span className="reply">{text.replace(/[#*_`]/g, '')}</span>}
      </span>
    </span>
  )
})
