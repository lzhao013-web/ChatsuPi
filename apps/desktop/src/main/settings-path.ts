import { randomUUID } from 'node:crypto'
import { ToolError } from '@chatsupi/core/modules'
import type { SettingsEdit } from '@chatsupi/modules'

export const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const reserved = new Set(['__proto__', 'prototype', 'constructor'])
const identity = (item: unknown) => record(item) ? item.id ?? item.instanceId ?? item.templateId ?? item.moduleId : undefined
export function fieldLookupHint(field: string, keys: string[]) {
  const spelling = (key: string) => key.replace(/[-_]/g, '').toLowerCase()
  const matches = keys.filter(key => spelling(key) === spelling(field))
  const suggestion = matches.length === 1 ? `请改用「${matches[0]}」。` : ''
  return `${suggestion}用 inspect_app_settings 在相同 scope 下查询 mode: "schema"、path: []，可列出可编辑的顶层字段。`
}
function index(array: unknown[], key: string) {
  const i = /^(0|[1-9]\d*)$/.test(key) ? Number(key) : array.findIndex(item => identity(item) === key)
  if (i < 0 || i >= array.length) throw new ToolError(`列表中没有 ID 或下标为「${key}」的成员。请用 mode: "list" 查询该列表，再使用结果中的 id 或 index。`)
  return i
}
function child(parent: unknown, key: string): unknown {
  if (reserved.has(key)) throw new ToolError(`「${key}」是保留字段，不能用于设置路径。`)
  if (Array.isArray(parent)) return parent[index(parent, key)]
  if (!record(parent)) throw new ToolError(`无法访问「${key}」：它的上一级不是对象或列表。请检查上一级路径。`)
  return Object.hasOwn(parent, key) ? parent[key] : undefined
}
export function fieldAt(root: unknown, path: string[]) { return path.reduce<unknown>(child, root) }
export function listing(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v, index) => record(v) ? { index, id: identity(v), name: v.name ?? v.label ?? v.title } : { index, value: v })
  return record(value) ? Object.keys(value) : value ?? null
}
export function jsonValue(text: string | undefined, ids?: Map<string,string>): unknown {
  if (text === undefined) throw new ToolError('缺少 JSON 值。')
  try { return JSON.parse(text, (key, v: unknown) => {
    if (reserved.has(key)) throw new ToolError('不能使用保留字段。')
    if (ids && typeof v === 'string' && /^\$new:[\p{L}\p{N}_-]+$/u.test(v)) { if (!ids.has(v)) ids.set(v, randomUUID()); return ids.get(v) }
    return v
  }) } catch (e) { if (e instanceof ToolError) throw e; throw new ToolError('设置值不是有效的 JSON。') }
}
const show = (v: unknown) => v === undefined ? '（未设置）' : JSON.stringify(v, null, 2)
/** 只修改本次快照的副本。每一步显示实际值，不用模型撰写审批摘要。 */
export function patchSettings(base: Record<string,unknown>, edits: SettingsEdit[], keys: string[], imageId?: string) {
  const next = structuredClone(base), lines: string[] = [], ids = new Map<string,string>()
  for (const { op, path: requestedPath, valueJson } of edits) {
    const path = requestedPath.map(key => ids.get(key) ?? key)
    const protectedKey = path.find(key => reserved.has(key))
    if (protectedKey) throw new ToolError(`路径 ${JSON.stringify(path)} 含有保留字段「${protectedKey}」，不能用于修改设置。`)
    if (!path.length || !keys.includes(path[0])) throw new ToolError(`路径 ${JSON.stringify(path)} 没有以可编辑的顶层字段开头。${fieldLookupHint(path[0] ?? '', keys)}`)
    if ((op === 'remove' || op === 'image') && valueJson !== undefined) throw new ToolError('删除和选图操作不接受 JSON 值。')
    if (op === 'image' && !imageId) throw new ToolError('请先选择本机图片。')
    const last = path.at(-1)!
    let parent: unknown = next
    const members: string[] = []
    for (const k of path.slice(0, -1)) {
      if (record(parent) && !Object.hasOwn(parent, k) && op !== 'remove') parent[k] = {}
      const member = child(parent, k)
      if (Array.isArray(parent) && record(member) && typeof member.name === 'string') members.push(`${member.name}（${identity(member) ?? k}）`)
      parent = member
    }
    const old = child(parent, last), label = [JSON.stringify(path), ...members].join(' · ')
    if (op === 'append') {
      const v = jsonValue(valueJson, ids)
      if (old === undefined && record(parent)) parent[last] = [v]
      else if (Array.isArray(old)) old.push(v)
      else throw new ToolError(`路径 ${JSON.stringify(path)} 不是列表，不能追加成员。要替换字段值，请用 set。`)
      lines.push(`${label} 新增：\n${show(v)}`)
    } else {
      if (op === 'remove' && old === undefined) throw new ToolError(`路径 ${JSON.stringify(path)} 没有可删除的值。请用 mode: "list" 查询上一级路径，核对要删除的字段。`)
      const v = op === 'remove' ? undefined : op === 'image' ? imageId : jsonValue(valueJson, ids)
      if (Array.isArray(parent)) { const i = index(parent, last); if (op === 'remove') parent.splice(i, 1); else parent[i] = v }
      else if (record(parent)) { if (op === 'remove') delete parent[last]; else parent[last] = v }
      else throw new ToolError('设置路径无效。')
      lines.push(`${label}\n原值：${show(old)}\n新值：${show(v)}`)
    }
  }
  return { next, lines, ids }
}
