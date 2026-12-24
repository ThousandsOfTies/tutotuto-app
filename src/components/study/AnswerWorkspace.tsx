import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PDFPane, type PDFPaneHandle } from '@home-teacher/common/components/study/PDFPane'
import type { PDFFileRecord } from '@home-teacher/common/utils/indexedDB'
import { useStudySplitResize } from '@home-teacher/common/hooks/useStudySplitResize'
import type { DrawingPath } from '@thousands-of-ties/drawing-common'
import type { AnswerLayout, AnswerReference } from './answerView'

interface PDFReferenceProps {
  reference: AnswerReference
  visible: boolean
  pdfRecord: PDFFileRecord
  pdfDoc: PDFPaneHandle['pdfDoc']
  drawingPaths: ReadonlyMap<number, DrawingPath[]>
  isCtrlPressed: boolean
}

const ignoreEdit = () => {}
const emptyPaths: DrawingPath[] = []

export function PDFReference({ reference, visible, pdfRecord, pdfDoc, drawingPaths, isCtrlPressed }: PDFReferenceProps) {
  const pane = useRef<PDFPaneHandle>(null)
  const referenceContainer = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(reference.pageNumber)

  useEffect(() => {
    const element = referenceContainer.current
    if (!element) return
    let width = 0
    const observer = new ResizeObserver(() => {
      const next = element.clientWidth
      if (!next) return
      const view = pane.current
      if (width && width !== next && view) {
        const pan = view.getPanOffset()
        view.setPanOffsetValue({ x: pan.x + (next - width) / 2, y: pan.y })
      }
      width = next
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={referenceContainer} style={{ height: '100%' }}>
      <PDFPane
        ref={pane}
        style={{ height: '100%' }}
        pdfDoc={pdfDoc}
        pdfRecord={pdfRecord}
        initialViewport={reference.viewport}
        pageNum={page}
        onPageChange={setPage}
        wheelPageNavigation={visible}
        drawingPaths={drawingPaths.get(page) ?? emptyPaths}
        drawingPathsByPage={drawingPaths}
        tool="none" color="" size={0} eraserSize={0}
        isCtrlPressed={isCtrlPressed}
        onPathAdd={ignoreEdit}
        onPathsChange={ignoreEdit}
      />
    </div>
  )
}

interface WorkspaceProps {
  layout: AnswerLayout
  reference: ReactNode
  children: ReactNode
}

export function AnswerWorkspace({ layout, reference, children }: WorkspaceProps) {
  const container = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState(false)
  const split = layout === 'AB' || layout === 'BA'
  const showReference = layout !== 'B'
  const { splitRatio, handleResizeStart, isResizing } = useStudySplitResize(
    'tutotuto.answerSplitRatio', () => container.current)

  // Mount A on demand, then retain its scroll position and B's live canvas.
  useEffect(() => {
    if (showReference) setOpened(true)
  }, [showReference])

  const referenceWidth = layout === 'BA' ? 1 - splitRatio : splitRatio
  return (
    <div ref={container} className="answer-workspace" style={{ flexDirection: layout === 'BA' ? 'row-reverse' : 'row' }}>
      <div hidden={!showReference} className="answer-reference"
        data-wheel-panel-navigation-ignore
        style={{ width: split ? `calc(${referenceWidth * 100}% - 3px)` : '100%' }}>
        {(showReference || opened) && reference}
      </div>
      {split && <div className="answer-divider" data-resizing={isResizing}
        onMouseDown={handleResizeStart} onTouchStart={handleResizeStart} />}
      <div className="answer-sheet" hidden={layout === 'A'}>{children}</div>
    </div>
  )
}
