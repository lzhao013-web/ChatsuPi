import { useRef, useState, type DragEvent } from 'react'

export type DropPlacement = 'before' | 'after'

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

function isInteractiveDragOrigin(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return target.closest('input, textarea, select') !== null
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
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null)
  const [over, setOver] = useState<DropIndicator | null>(null)

  const reset = () => {
    dragIndexRef.current = null
    setDraggingIndex(null)
    setOver(null)
  }

  const rowProps = (index: number) => ({
    draggable: enabled || undefined,
    'data-draggable': enabled ? 'true' : undefined,
    'data-dragging': draggingIndex === index ? 'true' : undefined,
    'data-drop': over?.index === index ? over.placement : undefined,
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
