import { z } from 'zod'

export const parameterKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/).refine(k => !Object.hasOwn(Object.prototype, k) && k !== 'prototype')
export const mediaScalars = z.record(parameterKey, z.union([z.string().max(4096), z.number(), z.boolean()]))

export function checkMediaExtra(reserved: RegExp, k: string, value?: unknown) {
  const name = k.replaceAll('_', '')
  if (reserved.test(name) || /key|token|auth|secret|passw|cookie|credential|webhook|callback|url|script|path|file|proxy|endpoint|address|host/i.test(name) || typeof value === 'string' && /^(?:Bearer |sk-|data:|https?:\/\/)/i.test(value.trim())) throw new Error(`额外参数不允许使用 ${k} 或其值。`)
}
export function mediaExtras(raw: string | undefined, reserved: RegExp) {
  if (!raw?.trim()) return {}
  let data: unknown
  try { data = JSON.parse(raw) } catch { throw new Error('额外参数须为 JSON 对象。') }
  const parsed = mediaScalars.safeParse(data)
  if (!parsed.success || Object.keys(parsed.data).length > 64) throw new Error('额外参数只接受英文标识符和字符串、数字或布尔值。')
  for (const [k, value] of Object.entries(parsed.data)) checkMediaExtra(reserved, k, value)
  return parsed.data
}
