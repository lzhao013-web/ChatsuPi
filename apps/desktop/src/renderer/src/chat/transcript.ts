import type { ChatMessage, RunSummary, ToolCallRecord } from '@chatsupi/core/chat-contracts'

export interface ReplyRow { id: string; message: ChatMessage | null; attempts: RunSummary[]; detached: boolean }

/** 已有回复跟随消息排序。没有输出的执行卡片使用运行开始时的位置，不参与模型上下文。 */
export function conversationRows(messages: ChatMessage[], executions: RunSummary[]): ReplyRow[] {
  const owners = new Map<string, RunSummary[]>()
  for (const run of executions) if (run.replyId !== null) {
    const attempts = owners.get(run.replyId) ?? []
    attempts.push(run); owners.set(run.replyId, attempts)
  }
  const ids = new Set(messages.map((message) => message.id))
  const slots = new Map<string | null, ReplyRow[]>()
  const detached: ReplyRow[] = []
  for (const [id, attempts] of owners) {
    if (ids.has(id) || attempts.some((run) => run.outputMessageId !== null || run.result.kind === 'replace')) continue
    const anchor = attempts[0].afterMessageId
    const row: ReplyRow = { id, message: null, attempts, detached: anchor !== null && !ids.has(anchor) }
    if (row.detached) detached.push(row)
    else { const rows = slots.get(anchor) ?? []; rows.push(row); slots.set(anchor, rows) }
  }
  return [
    ...(slots.get(null) ?? []),
    ...messages.flatMap((message): ReplyRow[] => [
      { id: message.id, message, attempts: message.author === 'model' ? owners.get(message.id) ?? [] : [], detached: false },
      ...(slots.get(message.id) ?? []),
    ]),
    ...detached,
  ]
}

export function callSummary(call: ToolCallRecord): string {
  if (typeof call.args !== 'object' || call.args === null) return ''
  const args = call.args as Record<string, unknown>
  for (const key of ['path', 'query', 'url', 'pattern']) if (typeof args[key] === 'string') return args[key]
  return ''
}
export function toolResultText(result: string): string {
  if (!result) return '尚无结果'
  // 旧的取消、中断记录保存的是纯文本，正常结果保存的是原生工具 JSON。
  let value: unknown
  try { value = JSON.parse(result) } catch { return result }
  if (typeof value !== 'object' || value === null || !('content' in value) || !Array.isArray(value.content)) return result
  const texts = value.content.flatMap((block: unknown) => typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string' ? [block.text] : [])
  return texts.length ? texts.join('\n') : '无文本结果，请查看原始记录'
}
export const runStatusNames = { running: '运行中', succeeded: '成功', failed: '失败', cancelled: '已取消', interrupted: '异常中断' }
export const triggerNames = { send: '发送', generate: '生成回复', retry: '重试', regenerate: '重新生成' }
