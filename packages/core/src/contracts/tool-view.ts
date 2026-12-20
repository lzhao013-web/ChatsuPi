import type { ContextToolGroup, ToolCallRecord, ToolInfo } from './tools'

// 取消或中断记录可能只有纯文本，执行完成的记录使用原生工具 JSON。
export function storedToolResult(result: string): { content?: unknown; details?: { summary?: unknown } } | null {
  try { return JSON.parse(result) } catch { return null }
}
export function toolResultText(result: string): string {
  if (!result) return '尚无结果'
  const value = storedToolResult(result)
  if (!Array.isArray(value?.content)) return result
  const texts = value.content.flatMap((block: unknown) => typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string' ? [block.text] : [])
  return texts.length ? texts.join('\n') : '无文本结果，请查看原始记录'
}

type HistoryGroup = Omit<ContextToolGroup, 'replyId'>
export type ToolGroupIndex = Omit<HistoryGroup, 'messages'> & { names: string[]; messageCount: number }
export type ToolGroupView = HistoryGroup | ToolGroupIndex

export function toolGroupIndex(group: ToolGroupView): ToolGroupIndex {
  if (!('messages' in group)) return group
  const { id, runId, enabled, beforeMessageId, textInReply, messages } = group
  const names = messages.flatMap(message => message.role === 'assistant'
    ? message.content.flatMap(block => block.type === 'toolCall' ? [block.name] : []) : [])
  return { id, runId, enabled, beforeMessageId, textInReply, names, messageCount: messages.length, ...(group.otherVersion && { otherVersion: true }) }
}

type ConfigurationChange = Extract<ToolCallRecord['changePreview'], { kind: 'configuration' }>
export interface ToolReceipt {
  summary?: string; sessionId?: string; entityId?: string; presetId?: string; sceneId?: string; globalSettings?: boolean; localPage?: string
}
export type ToolCallView = ToolCallRecord | (Omit<ToolCallRecord, 'tool' | 'result' | 'status' | 'changePreview'> & {
  status: 'succeeded'
  tool: Pick<ToolInfo, 'moduleId' | 'instanceId' | 'toolId' | 'label'> | null
  changePreview?: never
  configuration?: Pick<ConfigurationChange, 'image'>
  details?: ToolReceipt
})

// 只投影已成功的记录。审批、失败和结果未知的卡片仍能直接展示原始参数、修改预览和错误。
export function toolCallView(call: ToolCallRecord): ToolCallView {
  if (call.status !== 'succeeded') return call
  const { runId, step, callId, name, scope, createdAt, localError, tool, changePreview } = call
  const configuration = changePreview?.kind === 'configuration' ? { image: changePreview.image } : undefined
  const args = call.args && typeof call.args === 'object'
    ? Object.fromEntries(Object.entries(call.args).filter(([key]) => ['path', 'query', 'url', 'pattern', 'command', 'key', 'keys'].includes(key))) : {}
  let details: ToolReceipt | undefined
  if (configuration || tool?.toolId === 'local-settings-page' || name === 'run_command') {
    // 旧版命令结果可能是纯文本；完整结果仍可从执行记录读取。
    try {
      const value = (JSON.parse(call.result) as { details?: ToolReceipt } | null)?.details
      if (value) {
        const { summary, sessionId, entityId, presetId, sceneId, globalSettings, localPage } = value
        details = { summary, sessionId, entityId, presetId, sceneId, globalSettings, localPage }
      }
    } catch { /* 没有结构化摘要 */ }
  }
  return { runId, step, callId, name, args, scope, status: call.status, createdAt, localError, configuration, details,
    tool: tool && { moduleId: tool.moduleId, instanceId: tool.instanceId, toolId: tool.toolId, label: tool.label } }
}
