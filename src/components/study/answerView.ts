import type { PDFPaneHandle, PDFPaneViewport } from '@home-teacher/common/components/study/PDFPane'
import type { StudyPageTab } from '@home-teacher/common/hooks/useStudyPageView'
import type { PDFStudyMarkerRecord } from '@home-teacher/common/utils/indexedDB'

export type AnswerReference = { pageNumber: number; viewport?: PDFPaneViewport }
export type StudyTrace = PDFStudyMarkerRecord & { answerReference?: AnswerReference }
export type AnswerLayout = 'A' | 'B' | 'AB' | 'BA'

export function captureAnswerReference(
  isSplit: boolean, activeTab: StudyPageTab, releaseX: number,
  a: { page: number; pane: PDFPaneHandle | null },
  b: { page: number; pane: PDFPaneHandle | null },
): AnswerReference {
  const left = a.pane?.getContainerRect()
  const right = b.pane?.getContainerRect()
  // Use the rendered divider (including its width), not the stored split ratio.
  const divider = left && right ? (left.right + right.left) / 2 : left?.right ?? right?.left ?? 0
  const source = isSplit ? (releaseX < divider ? b : a) : (activeTab === 'A' ? a : b)
  const bounds = source === a ? left : right
  const pane = source.pane
  if (!pane || !bounds?.width || !bounds.height) return { pageNumber: source.page }
  return {
    pageNumber: source.page,
    viewport: {
      zoom: pane.getZoom(), panOffset: pane.getPanOffset(),
      width: bounds.width, height: bounds.height,
    },
  }
}

export function answerViewControls(layout: AnswerLayout, change: (layout: AnswerLayout) => void) {
  return {
    pageViewControlsEnabled: true,
    activeTab: layout === 'A' ? 'A' as const : 'B' as const,
    isSplitView: layout === 'AB' || layout === 'BA',
    toggleActiveTab: () => change(layout === 'B' ? 'A' : 'B'),
    toggleSplitView: () => change(layout === 'AB' ? 'BA' : 'AB'),
  }
}
