import type { GlobalConnection } from './configuration'
import type { ModelSettings } from './model'
import type { FieldValue, Material, PlannedStep, ProcessingStep } from './processing'
import type { ContentKind, ResourceSlot } from './entity-content'
import type { PanelProposal, PanelUpdateMode, ReplyActionKind, StatusActionRecord, StatusPanel, StatusPanelView, StatusValues } from './status-panel'

export interface FrozenStep extends PlannedStep { model: ModelSettings; connection: GlobalConnection }
export interface StepMaterial { base: Material[]; history: string[]; user?: string }

export interface PanelResourceRef { resourceId: string; label: string; type: ContentKind; assetId?: string }

/** 定稿后结算只需要本轮输入，不保存面板历史、编辑锚点和运行时作用域。 */
export interface SettlementInput {
  view: Pick<StatusPanelView, 'instanceId' | 'groupId' | 'resources' | 'content'> & { label?: string; design: Pick<StatusPanel, 'fields' | 'actions'> }
  origin: StatusValues
  /** 场景字段在整条回复之前的写入来源和保存范围。续写沿用原回复的起点。 */
  sceneOrigin?: { writers: Record<string, string>; memberFields: string[] }
  base: StatusValues
  protectedFields: string[]
  inputActions: StatusActionRecord[]
  originActions: StatusActionRecord[]
  actionCursor: number
  optionKinds: ReplyActionKind[]
  withChecks?: boolean
  inventoryTarget?: string
  update?: PanelUpdateMode
  slots?: readonly ResourceSlot[]
  candidates?: PanelResourceRef[]
  proposal?: PanelProposal
}

/** processing_runs.resume_json 的持久化契约。 */
export interface ProcessingResume {
  steps: { p: FrozenStep; material: StepMaterial }[]
  previous: Record<string, FieldValue>
  trigger: ProcessingStep['triggers'][number]
  version: number
  panels?: SettlementInput[]
  settlementModels?: Record<string, { model: ModelSettings; connection: GlobalConnection }>
  /** 旧版只保存一块面板和一个结算模型。 */
  panel?: SettlementInput
  statusUser: string | null
  allowTools: boolean
  settlementModel?: { model: ModelSettings; connection: GlobalConnection }
  mainModel: ModelSettings
  mainConnection: GlobalConnection
}
