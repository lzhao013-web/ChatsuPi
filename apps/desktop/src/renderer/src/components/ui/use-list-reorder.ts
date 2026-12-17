import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent } from 'react'

export type DropPlacement = 'before' | 'after'

const INTERACTIVE_DRAG_ORIGIN_SELECTOR = 'button, a, input, textarea, select, label, summary, [role="button"], [role="switch"], [role="checkbox"], [role="link"]'

/** 按拖拽源索引、目标索引与落点方向生成重排后的新数组；顺序未变时返回原引用。 */
export function reorderList<T>(
  items: readonly T[],
  fromIndex: number,
  targetIndex: number,
  placement: DropPlacement,
): T[] {
  if (
    fromIndex < 0 || fromIndex >= items.length
    || targetIndex < 0 || targetIndex >= items.length
    || fromIndex === targetIndex
  ) {
    return items as T[]
  }
  let insertIndex = fromIndex < targetIndex ? targetIndex - 1 : targetIndex
  if (placement === 'after') insertIndex += 1
  if (insertIndex === fromIndex) return items as T[]
  const next = [...items]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(insertIndex, 0, moved)
  return next
}

interface DropIndicator {
  index: number
  placement: DropPlacement
}

/** 判断指针起点是否位于行内交互控件上；拖拽手柄始终允许启动拖拽。 */
export function isInteractiveDragOrigin(target: EventTarget | null): boolean {
  const element = typeof Element !== 'undefined' && target instanceof Element
    ? target
    : typeof Node !== 'undefined' && target instanceof Node
      ? target.parentElement
      : null
  if (!element) return false
  if (element.closest('.drag-handle')) return false
  return element.closest(INTERACTIVE_DRAG_ORIGIN_SELECTOR) !== null
}

/** 为列表行提供隔离的原生 HTML5 拖拽重排状态与事件绑定，同时保留键盘箭头按钮兜底。 */
export function useListReorder({
  enabled,
  onReorder,
}: {
  enabled: boolean
  onReorder: (fromIndex: number, targetIndex: number, placement: DropPlacement) => void
}) {
  const dragIndexRef = useRef<number | null>(null)
  const enabledRef = useRef(enabled)
  const restoreRef = useRef<(() => void) | null>(null)
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [over, setOver] = useState<DropIndicator | null>(null)

  const clearRestore = () => {
    restoreRef.current?.()
    restoreRef.current = null
  }

  useEffect(() => {
    enabledRef.current = enabled
    if (!enabled) {
      restoreRef.current?.()
      restoreRef.current = null
    }
  }, [enabled])

  useEffect(() => () => {
    restoreRef.current?.()
    restoreRef.current = null
  }, [])

  const reset = () => {
    dragIndexRef.current = null
    setDraggingIndex(null)
    setOver(null)
  }

  // 在指针按下阶段临时关闭交互控件上的 draggable，避免点击轻微抖动触发原生拖拽而吞掉 click。
  const syncDraggable = (row: HTMLElement, target: EventTarget | null) => {
    const nextDraggable = !isInteractiveDragOrigin(target)
    if (row.draggable === nextDraggable) return
    clearRestore()
    row.draggable = nextDraggable
    if (!nextDraggable) {
      const restore = () => {
        window.removeEventListener('pointerup', restore)
        window.removeEventListener('pointercancel', restore)
        window.removeEventListener('mouseup', restore)
        if (restoreRef.current === restore) restoreRef.current = null
        if (row.isConnected) row.draggable = enabledRef.current
      }
      restoreRef.current = restore
      window.addEventListener('pointerup', restore)
      window.addEventListener('pointercancel', restore)
      window.addEventListener('mouseup', restore)
    }
  }

  const rowProps = (index: number) => ({
    draggable: enabled || undefined,
    'data-draggable': enabled ? 'true' : undefined,
    'data-dragging': draggingIndex === index ? 'true' : undefined,
    'data-drop': over?.index === index ? over.placement : undefined,
    onPointerDownCapture: enabled ? (event: PointerEvent<HTMLElement>) => {
      syncDraggable(event.currentTarget, event.target)
    } : undefined,
    onMouseDownCapture: enabled ? (event: MouseEvent<HTMLElement>) => {
      syncDraggable(event.currentTarget, event.target)
    } : undefined,
    onDragStart: enabled ? (event: DragEvent<HTMLElement>) => {
      if (isInteractiveDragOrigin(event.target)) {
        event.preventDefault()
        return
      }
      dragIndexRef.current = index
      setDraggingIndex(index)
      setOver(null)
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', String(index))
    } : undefined,
    onDragOver: enabled ? (event: DragEvent<HTMLElement>) => {
      const from = dragIndexRef.current
      if (from === null || from === index) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const rect = event.currentTarget.getBoundingClientRect()
      const placement: DropPlacement = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      setOver((current) => (current?.index === index && current.placement === placement ? current : { index, placement }))
    } : undefined,
    onDragLeave: enabled ? (event: DragEvent<HTMLElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
      setOver((current) => (current?.index === index ? null : current))
    } : undefined,
    onDrop: enabled ? (event: DragEvent<HTMLElement>) => {
      const from = dragIndexRef.current
      if (from === null) return
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      const placement: DropPlacement = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
      reset()
      if (from !== index) onReorder(from, index, placement)
    } : undefined,
    onDragEnd: enabled ? () => {
      reset()
    } : undefined,
  })

  return { rowProps, dragging: draggingIndex !== null }
}
