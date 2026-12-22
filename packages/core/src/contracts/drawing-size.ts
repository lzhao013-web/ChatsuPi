import { z } from 'zod'

const step = 32
export const maxDrawingBytes = 64 * 1024 * 1024
export const maxDrawingPixels = 32_000_000
export const maxDrawingSide = 8192
const side = z.int().min(step).max(maxDrawingSide).multipleOf(step)
export const pixelSize = z.strictObject({ width: side, height: side }).refine(({ width, height }) => width * height <= maxDrawingPixels, '总计不能超过 3200 万像素。')
export const aspectRatio = z.string().regex(/^[1-9]\d*:[1-9]\d*$/, '画幅比例应为两个正整数，例如 16:9。')

type Pixels = z.infer<typeof pixelSize>
export function resolvePixels({ width, height, ratio }: Partial<Pixels> & { ratio?: string }): Pixels | undefined {
  if (width !== undefined || height !== undefined) {
    if (ratio !== undefined) throw new Error('不能同时指定宽高和画幅比例。')
    const parsed = pixelSize.safeParse({ width, height })
    if (!parsed.success) throw new Error(`请同时填写宽和高，两边均须为 ${step}–${maxDrawingSide} 之间的 ${step} 的整数倍，总计不超过 3200 万像素。`)
    return parsed.data
  }
  if (ratio === undefined) return undefined
  if (!aspectRatio.safeParse(ratio).success) throw new Error('画幅比例应为两个正整数，例如 16:9。')
  const [w, h] = ratio.split(':').map(Number)
  // 在约 2048² 像素的面积下分别对齐两边。明确指定的像素值不做取整。
  const scaled = (a: number, b: number) => step * Math.round(2048 * Math.sqrt(a / b) / step)
  const result = pixelSize.safeParse({ width: scaled(w, h), height: scaled(h, w) })
  if (!result.success) throw new Error('按此比例计算出的尺寸超出工作流范围，请调整画幅比例。')
  return result.data
}
