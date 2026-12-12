import type { GlobalConnection } from './configuration'
import type { ModelSettings } from './model'
import type { FieldValue, Material, PlannedStep, ProcessingStep } from './processing'
import type { ReplyActionKind, StatusActionRecord, StatusPanel, StatusPanelView, StatusValues } from './status-panel'

export interface FrozenStep extends PlannedStep { model: ModelSettings; connection: GlobalConnection }
export interface StepMaterial { base: Material[]; history: string[]; user?: string }

/** 定稿后结算只需要本轮输入，不保存面板历史、编辑锚点和运行时作用域。 */
export interface SettlementInput {
  view: Pick<StatusPanelView, 'instanceId' | 'groupId' | 'resources' | 'content'> & { design: Pick<StatusPanel, 'fields' | 'actions'> }
  origin: StatusValues
  base: StatusValues
  protectedFields: string[]
  inputActions: StatusActionRecord[]
  originActions: StatusActionRecord[]
  actionCursor: number
  optionKinds: ReplyActionKind[]
}

/** processing_runs.resume_json 的持久化契约。 */
export interface ProcessingResume {
  steps: { p: FrozenStep; material: StepMaterial }[]
  previous: Record<string, FieldValue>
  trigger: ProcessingStep['triggers'][number]
  version: number
  panel?: SettlementInput
  statusUser: string | null
  allowTools: boolean
  mainModel: ModelSettings
  mainConnection: GlobalConnection
}
