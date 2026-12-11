import type { Message, ToolCall } from '@earendil-works/pi-ai'
import type { StatusPanel, StatusValues } from './status-panel'

export type SearchProvider = 'tavily' | 'exa'
export interface ToolInfo {
  enabled: boolean; issue: string | null; key: string; instanceId: string; moduleId: string; moduleVersion: string; configVersion: number
  toolId: string; name: string; label: string; description: string; parameters: object
  afterReply?: true
  /** 启停随所属模块，不保存独立的会话工具偏好。 */
  moduleManaged?: true
  issueAction?: 'session-settings' | 'module-settings'
  sessionGrant?: { scope: string; notice: string; exactLabel?: string }
  /** 素材授权只允许使用素材，不代替本次请求的执行授权。 */
  resourceGrant?: { scope: string; label: string; required: boolean }
  /** 用户显式开启后按当前配置执行。涉及额外素材时还需要对应的素材授权。 */
  autoGrant?: { scope: string; label: string; notice: string; exactLabel: string; allowLabel: string; enableLabel: string }
  entityGrant?: { key: string; scope: string; notice: string }
  runGrant?: { label: string; notice: string }
}
export type ToolApprovalMemory = boolean | 'session' | 'run' | 'entity' | 'auto'
// 会话开关跟随工具实例，不使用包含版本、配置和资源范围的授权键。
export function toolPreferenceKey({ moduleId, instanceId, toolId }: Pick<ToolInfo, 'moduleId' | 'instanceId' | 'toolId'>): string {
  return JSON.stringify([moduleId, instanceId, toolId])
}
export interface ToolImageInput { label: string; shape: 'avatar' | 'portrait' | 'background'; url?: string }
export type ToolChangePreview = { kind: 'create' | 'edit'; path: string; text: string } | { kind: 'configuration'; title: string; text: string; image?: ToolImageInput & { id: string }; statusPanel?: { resources?: import('./entity-content').DisplayResource[]; content?: import('./entity-content').ContentSnapshot; design: StatusPanel; values: StatusValues; name: string } }
export interface ToolCallRecord {
  runId: string; step: number | null; callId: string; tool: ToolInfo | null; name: string; args: unknown; scope: string
  status: 'awaiting' | 'executing' | 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'unknown'
  proposedText?: Record<string, string>; approvedText?: Record<string, string>
  targetChoices?: { id: string; label: string; hint?: string }[]
  imageRequest?: ToolImageInput
  /** 已允许下载，正在取图。total 为响应声明的字节数，未知时为 null。 */
  imageDownload?: { loaded: number; total: number | null }
  changePreview?: ToolChangePreview
  approvedBy?: 'once' | 'run' | 'existing-run'
  result: string; createdAt: string
}
export interface TokenUsage { input: number; output: number; cacheRead: number; cacheReadReported?: true; cacheWrite: number; totalTokens: number; reasoning?: number }
export interface OutputCarrierResponse { stopReason: string; calls: ToolCall[]; text: string }
export interface RunStep {
  runId: string; sequence: number; text: string; toolCallIds: string[]
  textInReply?: true; toolTextOmitted?: true; thinking?: string; usage?: TokenUsage
  outputCarrier?: OutputCarrierResponse
  /** 本次模型请求的实测耗时，包含等待响应与流式输出，不包含工具处理。旧记录没有此字段。 */
  requestDurationMs?: number
}
export interface ToolGrant { key: string; scope: string; instanceId: string; entityWide?: true }
export interface ToolGroup {
  id: string; runId: string; textInReply?: true; messages: Message[]; enabled: boolean; beforeMessageId: string | null
}
export type ContextToolGroup = ToolGroup & { replyId: string | null }
