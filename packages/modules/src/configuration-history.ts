import { z } from 'zod'
import { toolResultText, type RequestSnapshot } from '@chatsupi/core/chat-contracts'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import { output } from './configuration-changes'
import type { ConfigurationActions } from './configuration-tools'
import { endBoundary, OUTPUT_BYTES, startBoundary, textEnd } from './text-window'
import { parseToolArguments } from './tool-arguments'

const address = z.strictObject({
  target: z.string().trim().min(1).max(120).describe('会话 ID 或准确标题，优先使用引用或目录中的 ID。'),
  memberId: z.uuid().optional().describe('多人会话必填，先查 session / roster。本场仅限当前发言者。单聊省略。'),
})
const version = z.int().positive().optional().describe('续页照抄上次返回的 version。')
const readArgs = address.extend({
  version,
  start: z.int().positive().optional().describe('原消息序号，从 1 开始。省略时读最近 limit 条。'),
  limit: z.int().min(1).max(100).default(10).describe('消息条数。指定 start 时按原序号范围读取。'),
  offset: z.int().nonnegative().optional().describe('长消息续读位置，复制 next。'),
}).refine(a => !a.offset || (a.start && a.version), '续读长消息请同时提供 start 和 version。')
const searchArgs = address.extend({
  version,
  query: z.string().trim().min(1).max(120).describe('不区分大小写的字面关键词。'),
  context: z.int().min(0).max(3).default(0).describe('每条命中前后各带几条相邻消息的片段。'),
  before: z.int().positive().optional().describe('查找此原消息序号之前的消息。'),
  limit: z.int().min(1).max(20).default(5),
})
const runArgs = address.extend({
  mode: z.enum(['list', 'worldBooks', 'request', 'tools']),
  before: z.uuid().optional().describe('仅 list 翻页使用。'),
  runId: z.uuid().optional().describe('除 list 外必填，使用消息或 list 返回的 runId。'),
  sequence: z.int().nonnegative().optional().describe('worldBooks 和 request 必填，使用 list 返回的请求序号。'),
  callId: z.string().min(1).optional().describe('仅 tools。省略时列出调用，指定后查看该次参数和文本结果。'),
  offset: z.int().nonnegative().optional().describe('长记录续读位置，复制 next。'),
}).refine(a => a.mode === 'list' ? !a.runId && a.sequence === undefined && !a.callId
  : a.runId && !a.before && (a.mode === 'tools' ? a.sequence === undefined : a.sequence !== undefined && !a.callId),
'list 只接受 before 翻页。其余模式必须指定 runId。request 和 worldBooks 另需 sequence。tools 可选 callId。')

type Reader = ReturnType<ConfigurationActions['historyReader']>
type Messages = ReturnType<Reader['messages']>
type RunArgs = z.infer<typeof runArgs>

function readMessages(reader: Reader, args: z.infer<typeof readArgs>) {
  const all = reader.messages(), { limit, start, offset = 0 } = args
  const page = start === undefined ? all.slice(-limit) : all.filter(m => m.number >= start && m.number < start + limit)
  const messages = []
  let bytes = OUTPUT_BYTES
  const version = reader.version
  const link = (number: number, count: number, offset = 0) => ({ ...args, version, start: number, limit: count, offset })
  const first = start ?? page[0]?.number
  const older = all.findLast(m => m.number < first)
  const previous = older ? link(Math.max(1, older.number - limit + 1), Math.min(limit, older.number)) : null
  for (const [index, m] of page.entries()) {
    const from = index === 0 ? offset : 0
    if (from > m.text.length || startBoundary(m.text, from) !== from) throw new ToolError('消息续读位置无效，请复制 next。')
    const end = textEnd(m.text, from, m.text.length, bytes)
    const text = m.text.slice(from, end)
    if (text || !m.text) messages.push({ ...m, text, offset: from })
    bytes -= Buffer.byteLength(text)
    if (end < m.text.length) {
      const remaining = start === undefined ? page.length - index : start + limit - m.number
      return { version, messages, previous, next: link(m.number, remaining, end) }
    }
  }
  const newer = start !== undefined && all.find(m => m.number >= start + limit)
  const next = newer ? link(newer.number, limit) : null
  return { version, messages, previous, next }
}

function excerpt(m: Messages[number], from: number, to: number) {
  const start = startBoundary(m.text, Math.max(0, from)), end = endBoundary(m.text, Math.min(m.text.length, to))
  return { number: m.number, author: m.author, role: m.role, speaker: m.speaker?.name, text: m.text.slice(start, end), truncated: start > 0 || end < m.text.length }
}
function searchMessages(reader: Reader, args: z.infer<typeof searchArgs>) {
  const all = reader.messages(), { query, context, limit, before } = args
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const matches = []
  let bytes = 0
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i]
    if (before && m.number >= before) continue
    const found = pattern.exec(m.text)
    if (!found) continue
    const match = { ...excerpt(m, found.index - 160, found.index + found[0].length + 160), id: m.id, runId: m.runId,
      before: all.slice(Math.max(0, i - context), i).map(v => excerpt(v, v.text.length - 160, v.text.length)),
      after: all.slice(i + 1, i + 1 + context).map(v => excerpt(v, 0, 160)) }
    bytes += Buffer.byteLength(JSON.stringify(match))
    if (matches.length === limit || bytes > OUTPUT_BYTES) return { version: reader.version, matches, next: { ...args, version: reader.version, before: m.number + 1 } }
    matches.push(match)
  }
  return { version: reader.version, matches, next: null }
}

// 只读取来源映射标出的文字范围，不能把同一字段的其他指令、图片或原生工具交互一起交给模型。
function requestSources({ payloadJson, sources }: RequestSnapshot, booksOnly: boolean) {
  if (!sources?.length) return { available: false, reason: '这次请求没有来源映射，无法核对原文或世界书命中。' }
  if (booksOnly) return { available: true, sources: sources.flatMap(({ title, origin, activation, locations }) =>
    activation ? [{ title, origin, activation, located: locations.some(l => l.range) }] : []) }
  const body: Record<string, unknown> = JSON.parse(payloadJson)
  return { available: true, sources: sources.filter(s => s.kind !== 'tools').map(({ kind, title, origin, activation, locations }) => {
    const parts = locations.flatMap(({ path, range }) => {
      if (!range) return []
      const field = path.reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], body)
      return typeof field === 'string' ? [field.slice(range.start, range.end)] : []
    })
    const [key, index] = locations[0]?.path ?? []
    const collection = body[key]
    const role = Array.isArray(collection) && typeof index === 'number' ? collection[index]?.role : undefined
    return { kind, title, origin, activation, role, located: parts.length > 0, text: parts.join('\n') }
  }) }
}
const modeLabels = { list: '列出生成记录', worldBooks: '查看世界书命中', request: '查看历史请求文本', tools: '列出工具调用' }
function runRecord(reader: Reader, args: RunArgs) {
  const { mode, before, runId, sequence, callId } = args
  if (mode === 'list') {
    const { runs, next } = reader.runs(before ?? null)
    return { runs, next: next && { ...args, before: next } }
  }
  if (mode === 'tools') {
    const record = reader.calls(runId!, callId)
    return record.result === undefined ? record : { ...record, result: toolResultText(record.result) }
  }
  return requestSources(reader.request(runId!, sequence!), mode === 'worldBooks')
}

function inspectRun(reader: Reader, { offset = 0, ...args }: RunArgs) {
  const record = runRecord(reader, args)
  const json = JSON.stringify(record)
  if (!offset && Buffer.byteLength(json) <= OUTPUT_BYTES) return record
  if (offset >= json.length || startBoundary(json, offset) !== offset) throw new ToolError('记录续读位置无效，请复制 next。')
  const end = textEnd(json, offset, json.length)
  return { fragment: json.slice(offset, end), next: end < json.length ? { ...args, offset: end } : null }
}

export function configurationHistory(actions: ConfigurationActions, sessionId: string): ToolContribution[] {
  function tool<T extends z.infer<typeof address>>(schema: z.ZodType<T>, { toolId, name, label, description, scope, identity, grant, notice, read }: {
    toolId: string; name: string; label: string; description: string; notice: string
    scope: (a: T) => string; identity: (a: T) => (string | number | null)[]; grant?: string
    read: (reader: Reader, args: T) => unknown
  }): ToolContribution {
    return { toolId, resolveTargets: raw => {
      const args = parseToolArguments(schema, raw)
      return actions.settings.targets('session', args.target).map(t => ({ ...t, args: { ...args, target: t.id } }))
    }, scope: async raw => {
      const args = parseToolArguments(schema, raw)
      const member = actions.settings.readMember({ scope: 'session', target: args.target, memberId: args.memberId, mode: 'value', path: ['context'] })
      return `${scope(args)}${member ? ` · 成员「${member}」（${args.memberId}）` : ''}`
    }, tool: {
      name, label, description, parameters: z.toJSONSchema(schema, { io: 'input' }),
      approvalPolicy: (raw, target) => {
        const args = parseToolArguments(schema, raw)
        const owner = target ? `${target.label}（${target.id.slice(-8)}）` : args.target
        return { rules: [{ range: 'resource', durations: ['run', 'session'], identity: [args.memberId ?? null, ...identity(args)],
          scope: `${owner}${args.memberId ? ` · 成员 ${args.memberId}` : ''} · ${grant ?? scope(args)}` }], notice: `结果会发给当前模型并保存在工具记录中。${notice}` }
      },
      execute: async (_call, raw) => {
        const args = parseToolArguments(schema, raw)
        try {
          const reader = actions.historyReader(sessionId, args.target, args.memberId)
          if ('version' in args && args.version !== undefined && args.version !== reader.version) throw new ToolError('会话已更新，请重新查询。', { code: 'version_conflict' })
          return output(JSON.stringify(read(reader, args)))
        } catch (error) {
          if (error instanceof ToolError) throw error
          throw new ToolError('无法读取指定记录，请核对会话、成员、运行和分页参数。', { code: 'unavailable' })
        }
      },
    } }
  }
  return [
    tool(readArgs, {
      toolId: 'read-messages', name: 'read_session_messages', label: '读取会话消息',
      description: '按会话顺序读当前选中版本的已保存原文，不含草稿、已排除或成员不可见消息。复制 previous 或 next 翻页。',
      scope: a => a.start ? `读取第 ${a.start} 至 ${a.start + a.limit - 1} 条消息` : `读取最近 ${a.limit} 条消息`,
      identity: () => [], grant: '读取任意可见消息正文', notice: '重复授权可读取该会话同一成员可见的其他消息和新消息，不含历史请求。', read: readMessages,
    }),
    tool(searchArgs, {
      toolId: 'search-messages', name: 'search_session_messages', label: '搜索会话消息',
      description: '在指定会话当前版本中搜索消息正文，不含已排除或成员不可见消息。按新到旧返回每条消息的首次命中片段，复制 next 翻页。用 number 作为 read_session_messages 的 start 查原文。',
      scope: a => `搜索「${a.query}」，前后各 ${a.context} 条片段`,
      identity: a => [a.query, a.context], notice: '相同搜索可翻页，结果可能随会话变化。', read: searchMessages,
    }),
    tool(runArgs, {
      toolId: 'inspect-run', name: 'inspect_session_run', label: '查看生成记录',
      description: 'list 按新到旧列运行与请求序号。worldBooks 查该次请求的世界书条目和触发原因，request 查快照中可定位的上下文文本。located 为 false 代表无法核实实际请求字段。tools 列运行的工具调用，再带 callId 查参数与文本结果。复制 next 续读。',
      scope: a => [a.callId ? '查看工具参数与文本结果' : modeLabels[a.mode], a.runId, a.sequence !== undefined && `请求 #${a.sequence}`, a.callId].filter(Boolean).join(' · '),
      identity: a => [a.mode, a.runId ?? null, a.sequence ?? null, a.callId ?? null],
      notice: '历史请求可能包含系统指令、记忆和后来编辑或删除的聊天。工具参数与结果可能含文件内容等私人资料。', read: inspectRun,
    }),
  ]
}
