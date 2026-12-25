import { useAnswerResize } from '@home-teacher/common/hooks/useAnswerResize'
import { useAnswerViewport } from '@home-teacher/common/hooks/useAnswerViewport'
import { viewportCursorPosition, touchPair, useStrokeInput, drawStationaryStroke, resizeCanvasForDisplay, getCanvasLogicalSize } from '@thousands-of-ties/drawing-common'
import { useRef, useState, useEffect, forwardRef, useImperativeHandle, type RefObject } from 'react'
import { ICON_SVG } from '../../constants/icons'
import type { PDFStudyAnswerState } from '@home-teacher/common/utils/indexedDB'
import { CanvasUndoHistory, doPathsIntersect, isScratchPattern, type DrawingPath } from '@thousands-of-ties/drawing-common'
import VoiceTextEditor from './VoiceTextEditor'
import './AnswerPanel.css'

export interface AnswerPanelHandle {
  getCompositeImage: () => Promise<string | null>
  getAnswerState: () => PDFStudyAnswerState | null
  undo: () => void
  clear: () => void
  canUndo: boolean
}

interface AnswerPanelProps {
  thumbnailRef: RefObject<HTMLCanvasElement>
  questionImage: string | null
  initialAnswerState?: PDFStudyAnswerState
  onAnswerStateChange?: (state: PDFStudyAnswerState) => void
  paperOrientation?: 'portrait' | 'landscape'
  penColor: string
  penSize: number
  isEraserMode: boolean
  isTextMode: boolean
  textFontSize: number
  textDirection: 'horizontal' | 'vertical-rl' | 'vertical-lr'
  eraserSize: number
  onCanUndoChange?: (canUndo: boolean) => void
}

type AnswerText = PDFStudyAnswerState['texts'][number]
type AnswerStroke = PDFStudyAnswerState['strokes'][number]

// Exclude unused paper while keeping annotations beyond the original crop in view.
const thumbnailBounds = (question: NonNullable<PDFStudyAnswerState['questionLayout']>,
  strokes: AnswerStroke[], texts: AnswerText[]) => {
  let left = question.x, top = question.y
  let right = left + question.width, bottom = top + question.height
  const include = (x: number, y: number, width: number, height: number) => {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + width)
    bottom = Math.max(bottom, y + height)
  }
  for (const stroke of strokes) {
    if (stroke.eraser) continue
    const radius = stroke.width / 2
    for (const [x, y] of stroke.points) include(x - radius, y - radius, stroke.width, stroke.width)
  }
  for (const annotation of texts) {
    const lines = annotation.text.split('\n')
    const length = lines.reduce((max, line) => Math.max(max, line.length), 0)
    const step = annotation.fontSize * 1.3
    const horizontal = annotation.direction === 'horizontal'
    include(annotation.x, annotation.y, (horizontal ? length : lines.length) * step,
      (horizontal ? lines.length : length) * step)
  }
  return { left, top, width: right - left, height: bottom - top }
}

const toDrawingPath = (stroke: AnswerStroke): DrawingPath => ({
  points: stroke.points.map(([x, y]) => ({ x, y })),
  color: stroke.color,
  width: stroke.width,
})

const redrawAnswerStrokes = (canvas: HTMLCanvasElement, strokes: AnswerStroke[]) => {
  const ctx = canvas.getContext('2d')!
  const logicalSize = getCanvasLogicalSize(canvas)
  ctx.clearRect(0, 0, logicalSize.width, logicalSize.height)
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue
    ctx.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over'
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = stroke.width
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (drawStationaryStroke(ctx, toDrawingPath(stroke).points, stroke.width)) continue
    ctx.beginPath()
    ctx.moveTo(stroke.points[0][0], stroke.points[0][1])
    for (const [x, y] of stroke.points.slice(1)) ctx.lineTo(x, y)
    ctx.stroke()
  }
  ctx.globalCompositeOperation = 'source-over'
}

interface AnswerSnapshot {
  strokes: AnswerStroke[]
  texts: AnswerText[]
}

function drawAnswerText(ctx: CanvasRenderingContext2D, annotation: AnswerText): void {
  ctx.save()
  ctx.fillStyle = annotation.color
  ctx.font = `${annotation.fontSize}px sans-serif`
  ctx.textBaseline = 'top'
  const lines = annotation.text.split('\n')
  const lineHeight = annotation.fontSize * 1.3
  if (annotation.direction === 'horizontal') {
    lines.forEach((line, index) => ctx.fillText(line, annotation.x, annotation.y + index * lineHeight))
  } else {
    lines.forEach((line, column) => {
      const columnX = annotation.x + (annotation.direction === 'vertical-rl' ? lines.length - 1 - column : column) * lineHeight
      Array.from(line).forEach((character, row) => ctx.fillText(character, columnX, annotation.y + row * lineHeight))
    })
  }
  ctx.restore()
}

// Canvas layout constants
const SIDE_MARGIN = 48
const TOP_MARGIN = 36
const BOTTOM_MARGIN = 48
const MIN_IMAGE_WIDTH = 600  // enlarge small captures when the height limit allows it
const MAX_IMAGE_WIDTH = 1400
const MAX_IMAGE_HEIGHT = 900
const MIN_WRITING_HEIGHT = 420
const PAPER_ASPECT_RATIO = 297 / 210  // A4 long side / short side

const AnswerPanel = forwardRef<AnswerPanelHandle, AnswerPanelProps>(({
  thumbnailRef,
  questionImage,
  initialAnswerState,
  onAnswerStateChange,
  paperOrientation,
  penColor,
  penSize,
  isEraserMode,
  isTextMode,
  textFontSize,
  textDirection,
  eraserSize,
  onCanUndoChange,
}, ref) => {
  // bgCanvas: question image + writing area background (never modified by user)
  const bgCanvasRef = useRef<HTMLCanvasElement>(null)
  // drawCanvas: transparent overlay for pen strokes only
  const drawCanvasRef = useRef<HTMLCanvasElement>(null)
  const isDrawingRef = useRef(false)
  const lastPosRef = useRef<{ x: number; y: number } | null>(null)
  const historyRef = useRef(new CanvasUndoHistory<AnswerSnapshot>())
  const strokesRef = useRef<AnswerStroke[]>([])
  const activeStrokeRef = useRef<AnswerStroke | null>(null)
  const questionLayoutRef = useRef<PDFStudyAnswerState['questionLayout']>(undefined)
  const textAnnotationsRef = useRef<AnswerText[]>([])
  const [textAnnotations, setTextAnnotations] = useState<AnswerText[]>([])
  const editingTextRef = useRef<{ x: number; y: number; id?: string; initialText: string } | null>(null)
  const [editingText, setEditingText] = useState<{ x: number; y: number; id?: string; initialText: string } | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [eraserCursorPos, setEraserCursorPos] = useState<{ x: number; y: number; diameter: number } | null>(null)

  // Zoom & Pan state
  const containerRef = useRef<HTMLDivElement>(null)
  const { zoom, panOffset, restoreViewport, isPanning, isCtrlPressed, getViewport, applyPinch,
    startPanning, doPanning, stopPanning } = useAnswerViewport(containerRef)
  useAnswerResize(containerRef, bgCanvasRef, { getViewport, restoreViewport }, questionLayoutRef, SIDE_MARGIN)

  const [isPinching, setIsPinching] = useState(false)
  const gestureRef = useRef<{ startZoom: number; startPan: { x: number; y: number }; startDist: number; startCenter: { x: number; y: number } } | null>(null)
  const textTouchStartRef = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  useEffect(() => {
    onCanUndoChange?.(canUndo)
  }, [canUndo, onCanUndoChange])

  // Match the source PDF page orientation while keeping the capture centered above the writing space.
  const initCanvas = (img: HTMLImageElement) => {
    const bgCanvas = bgCanvasRef.current
    const drawCanvas = drawCanvasRef.current
    if (!bgCanvas || !drawCanvas) return

    // Keep tall captures within the top portion so the sheet remains writable.
    const displayScale = Math.min(
      Math.max(1, MIN_IMAGE_WIDTH / img.naturalWidth),
      MAX_IMAGE_WIDTH / img.naturalWidth,
      MAX_IMAGE_HEIGHT / img.naturalHeight,
    )
    let imgW = Math.round(img.naturalWidth * displayScale)
    let imgH = Math.round(img.naturalHeight * displayScale)
    const orientation = paperOrientation ?? (imgW > imgH ? 'landscape' : 'portrait')
    const paperSize = (imageWidth: number, imageHeight: number) => {
      const writingH = Math.max(MIN_WRITING_HEIGHT, Math.round(imageHeight * 0.7))
      const contentHeight = TOP_MARGIN + imageHeight + writingH + BOTTOM_MARGIN
      const contentWidth = imageWidth + SIDE_MARGIN * 2
      if (orientation === 'landscape') {
        const height = Math.max(800, contentHeight, Math.ceil(Math.max(1200, contentWidth) / PAPER_ASPECT_RATIO))
        return { w: Math.ceil(height * PAPER_ASPECT_RATIO), h: height }
      }
      const width = Math.max(800, contentWidth, Math.ceil(Math.max(1132, contentHeight) / PAPER_ASPECT_RATIO))
      return { w: width, h: Math.ceil(width * PAPER_ASPECT_RATIO) }
    }

    const saved = initialAnswerState
    const hasSavedPaper = saved && saved.canvasWidth > 0 && saved.canvasHeight > 0
    const savedLayout = saved?.questionLayout
    const hasSavedLayout = savedLayout && savedLayout.width > 0 && savedLayout.height > 0 &&
      [savedLayout.x, savedLayout.y, savedLayout.width, savedLayout.height].every(Number.isFinite)
    if (hasSavedLayout) {
      imgW = savedLayout.width
      imgH = savedLayout.height
    } else if (hasSavedPaper) {
      // Older histories recorded the paper size but omitted image placement.
      // Recover the former display size where the paper dimensions constrain it.
      const ratio = img.naturalWidth / img.naturalHeight
      let best: { width: number; height: number; difference: number } | undefined
      for (let height = 1; height <= MAX_IMAGE_HEIGHT; height++) {
        const expectedWidth = Math.round(height * ratio)
        for (let width = Math.max(1, expectedWidth - 2); width <= Math.min(MAX_IMAGE_WIDTH, expectedWidth + 2); width++) {
          const candidate = paperSize(width, height)
          if (candidate.w !== saved.canvasWidth || candidate.h !== saved.canvasHeight) continue
          const difference = Math.abs(width - imgW) + Math.abs(height - imgH)
          if (!best || difference < best.difference) best = { width, height, difference }
        }
      }
      if (best) {
        imgW = best.width
        imgH = best.height
      }
    }
    const { w, h } = hasSavedPaper ? { w: saved.canvasWidth, h: saved.canvasHeight } : paperSize(imgW, imgH)
    const imageLeft = hasSavedLayout ? savedLayout.x : Math.round((w - imgW) / 2)
    const imageTop = hasSavedLayout ? savedLayout.y : TOP_MARGIN
    questionLayoutRef.current = { x: imageLeft, y: imageTop, width: imgW, height: imgH }
    console.log('[AnswerPanel] initCanvas:', { naturalW: img.naturalWidth, naturalH: img.naturalHeight, displayScale, imgW, imgH })

    resizeCanvasForDisplay(bgCanvas, w, h)
    resizeCanvasForDisplay(drawCanvas, w, h)
    console.log('[AnswerPanel] canvas size:', { w, h, orientation })

    const ctx = bgCanvas.getContext('2d')!

    // White background
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)

    // Question image
    ctx.drawImage(img, imageLeft, imageTop, imgW, imgH)

    // Clear draw canvas (fully transparent)
    const dCtx = drawCanvas.getContext('2d')!
    dCtx.clearRect(0, 0, w, h)

    historyRef.current.clear()
    strokesRef.current = []
    activeStrokeRef.current = null
    let restoredTexts: AnswerText[] = []
    if (saved && saved.canvasWidth > 0 && saved.canvasHeight > 0) {
      const scaleX = w / saved.canvasWidth
      const scaleY = h / saved.canvasHeight
      const lineScale = Math.sqrt(scaleX * scaleY)
      for (const stroke of saved.strokes ?? []) {
        if (stroke.points.length < 2) continue
        dCtx.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over'
        dCtx.strokeStyle = stroke.color
        dCtx.lineWidth = stroke.width * lineScale
        dCtx.lineCap = 'round'
        dCtx.lineJoin = 'round'
        if (drawStationaryStroke(dCtx, stroke.points.map(([x, y]) => ({ x: x * scaleX, y: y * scaleY })), stroke.width * lineScale)) continue
        dCtx.beginPath()
        dCtx.moveTo(stroke.points[0][0] * scaleX, stroke.points[0][1] * scaleY)
        for (const [x, y] of stroke.points.slice(1)) dCtx.lineTo(x * scaleX, y * scaleY)
        dCtx.stroke()
      }
      dCtx.globalCompositeOperation = 'source-over'
      strokesRef.current = (saved.strokes ?? []).map(stroke => ({
        ...stroke,
        width: stroke.width * lineScale,
        points: stroke.points.map(([x, y]): [number, number] => [x * scaleX, y * scaleY]),
      }))
      restoredTexts = (saved.texts ?? []).map(annotation => ({
        ...annotation,
        x: annotation.x * scaleX,
        y: annotation.y * scaleY,
        fontSize: annotation.fontSize * lineScale,
      }))
    }
    textAnnotationsRef.current = restoredTexts
    setTextAnnotations(restoredTexts)
    editingTextRef.current = null
    setEditingText(null)
    setCanUndo(false)
    onCanUndoChange?.(false)
  }

  // Paint directly into the small toolbar canvas, without encoding a submission image.
  const paintThumbnail = () => {
    const target = thumbnailRef.current
    const bg = bgCanvasRef.current
    const ink = drawCanvasRef.current
    const ctx = target?.getContext('2d')
    if (!target || !bg || !ink || !ctx || !questionLayoutRef.current) return
    const { width, height } = getCanvasLogicalSize(bg)
    const bounds = thumbnailBounds(questionLayoutRef.current, strokesRef.current, textAnnotationsRef.current)
    const scale = Math.min((target.width - 12) / bounds.width, (target.height - 12) / bounds.height)
    ctx.save()
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, target.width, target.height)
    ctx.translate((target.width - bounds.width * scale) / 2 - bounds.left * scale,
      (target.height - bounds.height * scale) / 2 - bounds.top * scale)
    ctx.scale(scale, scale)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bg, 0, 0, width, height)
    ctx.drawImage(ink, 0, 0, width, height)
    textAnnotationsRef.current.forEach(annotation => drawAnswerText(ctx, annotation))
    ctx.restore()
  }

  // A breadcrumb can disappear on the PDF or at a fork while its sheet stays mounted.
  const previousThumbnail = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => {
    if (previousThumbnail.current !== thumbnailRef.current) {
      previousThumbnail.current = thumbnailRef.current
      paintThumbnail()
    }
  })

  // Load image and init canvas when questionImage changes
  useEffect(() => {
    if (!questionImage) return
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      initCanvas(img)
      paintThumbnail()
      // Reset zoom/pan on new image
      const container = containerRef.current
      const style = container ? getComputedStyle(container) : null
      const imageWidth = bgCanvasRef.current ? getCanvasLogicalSize(bgCanvasRef.current).width : 0
      const availableWidth = container && style
        ? container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        : imageWidth
      restoreViewport({ zoom: 1, panOffset: { x: Math.min(0, (availableWidth - imageWidth) / 2), y: 0 } })
    }
    img.src = questionImage
    return () => {
      cancelled = true
      img.onload = null
    }
  }, [questionImage, paperOrientation, initialAnswerState])


  const getAnswerState = (): PDFStudyAnswerState | null => {
    const canvas = drawCanvasRef.current
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null
    const activeStroke = activeStrokeRef.current
    const logicalSize = getCanvasLogicalSize(canvas)
    return {
      canvasWidth: logicalSize.width,
      canvasHeight: logicalSize.height,
      questionLayout: questionLayoutRef.current,
      strokes: activeStroke && activeStroke.points.length > 1
        ? [...strokesRef.current, activeStroke]
        : strokesRef.current,
      texts: textAnnotationsRef.current,
    }
  }

  const publishAnswerState = () => {
    const state = getAnswerState()
    if (state) onAnswerStateChange?.(state)
    paintThumbnail()
  }

  const updateTextAnnotations = (next: AnswerText[]) => {
    textAnnotationsRef.current = next
    setTextAnnotations(next)
    publishAnswerState()
  }

  const saveSnapshot = () => {
    const drawCanvas = drawCanvasRef.current
    if (!drawCanvas) return
    if (!historyRef.current.push(drawCanvas, {
      strokes: [...strokesRef.current],
      texts: [...textAnnotationsRef.current],
    })) return
    setCanUndo(true)
    onCanUndoChange?.(true)
  }

  const handleUndo = () => {
    const drawCanvas = drawCanvasRef.current
    if (!drawCanvas) return
    const snapshot = historyRef.current.undo(drawCanvas)?.state
    if (!snapshot) return
    strokesRef.current = snapshot.strokes
    activeStrokeRef.current = null
    updateTextAnnotations(snapshot.texts)
    const hasHistory = historyRef.current.length > 0
    setCanUndo(hasHistory)
    onCanUndoChange?.(hasHistory)
  }

  const handleClear = () => {
    const drawCanvas = drawCanvasRef.current
    if (!drawCanvas) return
    saveSnapshot()
    const ctx = drawCanvas.getContext('2d')!
    const logicalSize = getCanvasLogicalSize(drawCanvas)
    ctx.clearRect(0, 0, logicalSize.width, logicalSize.height)
    strokesRef.current = []
    activeStrokeRef.current = null
    updateTextAnnotations([])
    editingTextRef.current = null
    setEditingText(null)
  }

  // Composite bg + draw canvases into a single PNG
  const getCompositeImage = async (): Promise<string | null> => {
    const bgCanvas = bgCanvasRef.current
    const drawCanvas = drawCanvasRef.current
    if (!bgCanvas || !drawCanvas) return null

    const out = document.createElement('canvas')
    const logicalSize = getCanvasLogicalSize(bgCanvas)
    out.width = logicalSize.width
    out.height = logicalSize.height
    const ctx = out.getContext('2d')!
    ctx.drawImage(bgCanvas, 0, 0, out.width, out.height)
    ctx.drawImage(drawCanvas, 0, 0, out.width, out.height)
    textAnnotationsRef.current.forEach(annotation => drawAnswerText(ctx, annotation))
    return out.toDataURL('image/png')
  }

  useImperativeHandle(ref, () => ({
    getCompositeImage,
    getAnswerState,
    undo: handleUndo,
    clear: handleClear,
    canUndo,
  }), [canUndo, questionImage, onCanUndoChange, onAnswerStateChange])

  const getPos = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = drawCanvasRef.current!
    const rect = canvas.getBoundingClientRect()
    const logicalSize = getCanvasLogicalSize(canvas)
    const scaleX = logicalSize.width / rect.width
    const scaleY = logicalSize.height / rect.height
    return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY }
  }

  const beginText = (clientX: number, clientY: number) => {
    if (editingTextRef.current || !drawCanvasRef.current) return
    const canvas = drawCanvasRef.current
    const pos = getPos(clientX, clientY)
    const logicalSize = getCanvasLogicalSize(canvas)
    const editing = {
      x: Math.max(0, Math.min(logicalSize.width - 1, pos.x)),
      y: Math.max(0, Math.min(logicalSize.height - 1, pos.y)),
      initialText: '',
    }
    editingTextRef.current = editing
    setEditingText(editing)
  }

  const editText = (annotation: AnswerText) => {
    if (editingTextRef.current) return
    const editing = { x: annotation.x, y: annotation.y, id: annotation.id, initialText: annotation.text }
    editingTextRef.current = editing
    setEditingText(editing)
  }

  const cancelText = () => {
    editingTextRef.current = null
    setEditingText(null)
  }

  const commitText = (value: string) => {
    const editing = editingTextRef.current
    if (!editing) return
    cancelText()
    const nextText = value.trim()
    const current = textAnnotationsRef.current
    if (editing.id) {
      const existing = current.find(annotation => annotation.id === editing.id)
      if (!existing || existing.text === nextText) return
      saveSnapshot()
      updateTextAnnotations(nextText
        ? current.map(annotation => annotation.id === editing.id ? { ...annotation, text: nextText } : annotation)
        : current.filter(annotation => annotation.id !== editing.id))
    } else if (nextText) {
      saveSnapshot()
      updateTextAnnotations([...current, {
        id: `text-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        x: editing.x,
        y: editing.y,
        text: nextText,
        fontSize: textFontSize,
        color: penColor,
        direction: textDirection,
      }])
    }
  }

  const eraseText = (id: string) => {
    saveSnapshot()
    updateTextAnnotations(textAnnotationsRef.current.filter(annotation => annotation.id !== id))
  }

  const startDraw = (clientX: number, clientY: number) => {
    saveSnapshot()
    isDrawingRef.current = true
    const canvas = drawCanvasRef.current!
    const pos = getPos(clientX, clientY)
    const scale = getCanvasLogicalSize(canvas).width / canvas.getBoundingClientRect().width
    lastPosRef.current = pos
    activeStrokeRef.current = {
      points: [[Math.round(pos.x * 10) / 10, Math.round(pos.y * 10) / 10]],
      width: (isEraserMode ? eraserSize : penSize) * scale,
      color: penColor,
      eraser: isEraserMode,
    }
  }

  const drawTo = (clientX: number, clientY: number) => {
    if (!isDrawingRef.current || !lastPosRef.current || !drawCanvasRef.current) return
    const canvas = drawCanvasRef.current
    const ctx = canvas.getContext('2d')!
    const pos = getPos(clientX, clientY)
    const stroke = activeStrokeRef.current
    if (!stroke) return

    ctx.beginPath()
    ctx.moveTo(lastPosRef.current.x, lastPosRef.current.y)
    ctx.lineTo(pos.x, pos.y)
    ctx.globalCompositeOperation = stroke.eraser ? 'destination-out' : 'source-over'
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = stroke.width
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (!drawStationaryStroke(ctx, [lastPosRef.current, pos], ctx.lineWidth)) ctx.stroke()
    stroke.points.push([Math.round(pos.x * 10) / 10, Math.round(pos.y * 10) / 10])
    lastPosRef.current = pos
  }

  const stopDraw = () => {
    const stroke = activeStrokeRef.current
    if (stroke && stroke.points.length > 1) {
      const path = toDrawingPath(stroke)
      if (!stroke.eraser && isScratchPattern(path)) {
        strokesRef.current = strokesRef.current.filter(existing =>
          existing.eraser || !doPathsIntersect(path, toDrawingPath(existing))
        )
        if (drawCanvasRef.current) redrawAnswerStrokes(drawCanvasRef.current, strokesRef.current)
      } else {
        strokesRef.current = [...strokesRef.current, stroke]
      }
      activeStrokeRef.current = null
      publishAnswerState()
    }
    activeStrokeRef.current = null
    if (drawCanvasRef.current) {
      drawCanvasRef.current.getContext('2d')!.globalCompositeOperation = 'source-over'
    }
    isDrawingRef.current = false
    lastPosRef.current = null
  }

  const getEraserCursorPos = (clientX: number, clientY: number) =>
    viewportCursorPosition(containerRef.current, clientX, clientY, eraserSize)

  const cursor = isPanning ? 'grabbing' : (isCtrlPressed ? 'grab' : (isTextMode ? 'text' : (isEraserMode ? 'none' : ICON_SVG.penCursor(penColor))))
  const editedAnnotation = editingText?.id
    ? textAnnotations.find(annotation => annotation.id === editingText.id)
    : undefined
  const editingDirection = editedAnnotation?.direction ?? textDirection



  const strokeInput = useStrokeInput({
    eventTargetRef: drawCanvasRef,
    enabled: !isTextMode && !isCtrlPressed,
    onStart: point => startDraw(point.clientX, point.clientY),
    onMove: points => {
      for (const point of points) drawTo(point.clientX, point.clientY)
      const last = points[points.length - 1]
      if (isEraserMode && last) setEraserCursorPos(getEraserCursorPos(last.clientX, last.clientY))
    },
    onEnd: () => { stopDraw(); setEraserCursorPos(null) },
  })

  return (
    <div
      className="answer-panel-content"
      ref={containerRef}
      style={{ position: 'relative', overflow: 'hidden', touchAction: 'none' }}
    >
      <div
        className="answer-canvas-stack"
        style={{
          transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
          transition: isPanning || isPinching ? 'none' : 'transform 0.1s ease-out'
        }}
      >
        {/* Background layer: question image + writing area */}
        <canvas ref={bgCanvasRef} className="answer-bg-canvas" />
        {/* Drawing layer: transparent overlay for strokes */}
        <canvas
          ref={drawCanvasRef}
          className="answer-draw-canvas"
          style={{ cursor }}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch') return
            if (isCtrlPressed || e.button === 1) {
              startPanning(e.clientX, e.clientY)
            } else if (e.button === 0 && !isTextMode) {
              strokeInput.onPointerDown(e)
            }
          }}
          onClick={(e) => {
            if (isTextMode && !isCtrlPressed && e.button === 0) beginText(e.clientX, e.clientY)
          }}
          onPointerMove={(e) => {
            if (e.pointerType === 'touch') return
            if (isPanning) {
              doPanning(e.clientX, e.clientY)
            } else {
              if (!isTextMode) {
                if (isEraserMode) setEraserCursorPos(getEraserCursorPos(e.clientX, e.clientY))
                strokeInput.onPointerMove(e)
              }
            }
          }}
          onPointerUp={(e) => { strokeInput.onPointerUp(e); stopPanning() }}
          onPointerCancel={(e) => { strokeInput.onPointerCancel(e); stopPanning() }}
          onLostPointerCapture={strokeInput.onLostPointerCapture}
          onPointerLeave={() => { setEraserCursorPos(null) }}
          onTouchStart={(e) => {
            if (strokeInput.onTouchStart(e)) return
            if (e.touches.length === 2) {
              setIsPinching(true)
              strokeInput.cancel()
              textTouchStartRef.current = null
              const pair = touchPair(e.touches)
              const current = getViewport()
              gestureRef.current = { startZoom: current.zoom, startPan: current.panOffset, startDist: pair.distance, startCenter: pair.center }
            } else if (e.touches.length === 1) {
              const t = e.touches[0]
              if (isTextMode) {
                e.preventDefault()
                textTouchStartRef.current = { x: t.clientX, y: t.clientY, moved: false }
              }
            }
          }}
          onTouchMove={(e) => {
            if (strokeInput.onTouchMove(e)) return
            if (e.touches.length === 2 && gestureRef.current) {
              applyPinch(gestureRef.current, touchPair(e.touches))
            } else if (e.touches.length === 1) {
              const t = e.touches[0]
              if (isTextMode && textTouchStartRef.current) {
                if (Math.hypot(t.clientX - textTouchStartRef.current.x, t.clientY - textTouchStartRef.current.y) > 8) {
                  textTouchStartRef.current.moved = true
                }
              }
            }
          }}
          onTouchEnd={(e) => {
            if (e.touches.length < 2) setIsPinching(false)
            if (strokeInput.onTouchEnd(e)) return
            if (isTextMode && e.touches.length === 0 && textTouchStartRef.current && !textTouchStartRef.current.moved) {
              beginText(textTouchStartRef.current.x, textTouchStartRef.current.y)
            }
            textTouchStartRef.current = null
            stopPanning(); setEraserCursorPos(null); gestureRef.current = null
          }}
          onTouchCancel={(e) => {
            if (strokeInput.onTouchCancel(e)) return
            setIsPinching(false)
            textTouchStartRef.current = null
            stopPanning(); setEraserCursorPos(null); gestureRef.current = null
          }}
        />
        {textAnnotations.map(annotation => editingText?.id === annotation.id ? null : (
          <div
            key={annotation.id}
            className="answer-text-annotation"
            style={{
              left: annotation.x,
              top: annotation.y,
              fontSize: annotation.fontSize,
              color: annotation.color,
              writingMode: annotation.direction === 'horizontal' ? 'horizontal-tb' : annotation.direction,
              pointerEvents: isTextMode || isEraserMode ? 'auto' : 'none',
              cursor: isTextMode ? 'text' : isEraserMode ? 'crosshair' : 'default',
            }}
            onClick={() => {
              if (isTextMode) editText(annotation)
              else if (isEraserMode) eraseText(annotation.id)
            }}
          >
            {annotation.text}
          </div>
        ))}
        {editingText && (
          <VoiceTextEditor
            key={editingText.id ?? `${editingText.x}-${editingText.y}`}
            className="answer-text-editor"
            initialText={editingText.initialText}
            style={{
              position: 'absolute',
              left: editingText.x,
              top: editingText.y,
            }}
            textStyle={{
              fontSize: editedAnnotation?.fontSize ?? textFontSize,
              color: editedAnnotation?.color ?? penColor,
              writingMode: editingDirection === 'horizontal' ? 'horizontal-tb' : editingDirection,
            }}
            onCommit={commitText}
            onCancel={cancelText}
          />
        )}
      </div>
      {/* Eraser circle cursor */}
      {isEraserMode && eraserCursorPos && (
        <div
          style={{
            position: 'absolute',
            left: `${eraserCursorPos.x}px`,
            top: `${eraserCursorPos.y}px`,
            width: `${eraserSize}px`,
            height: `${eraserSize}px`,
            borderRadius: '50%',
            backgroundColor: 'rgba(255, 100, 100, 0.2)',
            border: '2px solid rgba(255, 100, 100, 0.6)',
            pointerEvents: 'none',
            transform: 'translate(-50%, -50%)',
            zIndex: 9999,
          }}
        />
      )}
    </div>
  )
})

AnswerPanel.displayName = 'AnswerPanel'

export default AnswerPanel
