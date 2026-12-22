import type { Message, ToolCall } from '@earendil-works/pi-ai'
import type { StatusPanel, StatusValues } from './status-panel'

export type SearchProvider = 'tavily' | 'exa'
export interface ToolInfo {
  enabled: boolean; issue: string | null; key: string; instanceId: string; moduleId: string; moduleVersion: string; configVersion: number
  toolId: string; name: string; label: string; description: string; parameters: object
  afterReply?: true
  /** 同类实例共用一个开关，不归入单个实例的工具列表。 */
  shared?: true
  /** 启停随所属模块，不保存独立的会话工具偏好。 */
  moduleManaged?: true
  issueAction?: 'session-settings' | 'module-settings'
  /** 统一入口可路由到的独立操作。 */
  operationKeys?: string[]
}
export type GrantDuration = 'run' | 'session' | 'entity'
export type GrantRange = 'resource' | 'all'
export interface GrantChoice { duration: GrantDuration; range: GrantRange }
export interface ToolApprovalOption extends GrantChoice { label: string; notice?: string; confirmLabel?: string }
export interface ToolRequestPreview {
  kind: 'drawing'
  scene: string
  target: string
  frame: string
  references: { id: string; name: string }[]
  batch?: { index: number; total: number }
}
export interface ToolApproval {
  id: string
  preview?: ToolRequestPreview & { modelAcceptsImages: boolean }
  actor: string
  connection: string
  options: ToolApprovalOption[]
  notice?: string
  onceLabel?: string
}
export interface ToolGrant extends GrantChoice {
  id: string
  effect: 'allow' | 'deny'
  actorId: string
  instanceId: string
  toolId: string
  toolLabel: string
  toolKey: string
  connectionKey: string
  connection: string
  key: string
  /** 仅展示授权时的资源描述，不参与匹配。 */
  scope: string
  createdAt: string
}
export type ToolAuthorization = { source: 'automatic' } | { source: 'experimental-auto' } | { source: 'once' } | { source: 'denied' }
  | { source: 'granted' | 'reused' | 'blocked'; grant: ToolGrant }
// 会话开关跟随工具实例，不使用包含版本、配置和资源范围的授权键。
export function toolPreferenceKey({ moduleId, instanceId, toolId }: Pick<ToolInfo, 'moduleId' | 'instanceId' | 'toolId'>): string {
  return JSON.stringify([moduleId, instanceId, toolId])
}
export interface ToolImageInput { label: string; shape: 'avatar' | 'portrait' | 'background'; url?: string }
export type ToolChangePreview = { kind: 'create' | 'edit'; path: string; text: string } | {
  kind: 'configuration'; title: string; text: string
  /** 要求用户逐次确认，值为确认按钮文字。不能自动批准或复用授权。 */
  confirmOnce?: string
  visualTrial?: import('./visuals').VisualTrialData
  image?: ToolImageInput & { id: string }
  statusPanel?: { resources?: import('./entity-content').DisplayResource[]; content?: import('./entity-content').ContentSnapshot; design: StatusPanel; values: StatusValues; name: string }
}
export interface ToolCallRecord {
  runId: string; step: number | null; callId: string; tool: ToolInfo | null; name: string; args: unknown; scope: string
  status: 'preparing' | 'awaiting' | 'executing' | 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'unknown'
  progress?: string
  proposedText?: Record<string, string>; approvedText?: Record<string, string>
  targetChoices?: { id: string; label: string; hint?: string }[]
  imageRequest?: ToolImageInput
  /** 已允许下载，正在取图。total 为响应声明的字节数，未知时为 null。 */
  imageDownload?: { loaded: number; total: number | null }
  changePreview?: ToolChangePreview
  approval?: ToolApproval
  authorization?: ToolAuthorization
  localError?: string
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
export interface ToolGroup {
  id: string; runId: string; textInReply?: true; messages: Message[]; enabled: boolean; beforeMessageId: string | null
}
export type ContextToolGroup = ToolGroup & { replyId: string | null; otherVersion?: true }
