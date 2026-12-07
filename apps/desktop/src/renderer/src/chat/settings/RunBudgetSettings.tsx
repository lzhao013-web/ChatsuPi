import { SettingsSection } from '../../components/ui/settings'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { operationTimeoutsSchema, runBudgetSchema, type GlobalConfiguration, type OperationTimeouts, type RunBudget } from '@chatsupi/core/configuration'
import { Button } from '../../components/ui/button'

const totalFields = ['requests', 'calls', 'milliseconds'] as const
const timeoutFields = ['requestMilliseconds', 'toolMilliseconds'] as const
const labels: Record<keyof RunBudget, string> = {
  requests: '模型请求上限', calls: '工具调用上限', milliseconds: '运行时间上限',
  requestMilliseconds: '单次模型请求超时', toolMilliseconds: '单工具执行超时',
}
const operationLabels: Record<keyof OperationTimeouts, string> = {
  statusDesign: '状态面板设计总超时', sessionTitle: '会话标题拟写总超时', modelList: '获取模型列表超时',
  tokenizerRequest: '分词服务计数超时', tokenizerDownload: '分词词表下载超时', drawing: '绘图超时',
  chatGptLogin: '等待 ChatGPT 授权超时', chatGptRefresh: 'ChatGPT 凭据刷新超时', regex: '单批正则处理超时',
}
export type BudgetField = keyof RunBudget | keyof OperationTimeouts
const operations = Object.keys(operationLabels) as (keyof OperationTimeouts)[]
const isOperation = (field: BudgetField): field is keyof OperationTimeouts => Object.hasOwn(operationLabels, field)
const fieldLabel = (field: BudgetField) => isOperation(field) ? operationLabels[field] : labels[field]
const isCount = (field: BudgetField) => field === 'requests' || field === 'calls'
const maxSeconds = runBudgetSchema.shape.milliseconds.unwrap().maxValue! / 1000

const invalidBudgetField = (config: GlobalConfiguration, field: BudgetField) => isOperation(field)
  ? !operationTimeoutsSchema.shape[field].safeParse(config.operationTimeouts?.[field]).success
  : !runBudgetSchema.shape[field].safeParse(config.runBudget?.[field]).success
export const firstInvalidBudgetField = (config: GlobalConfiguration): BudgetField | undefined =>
  [...totalFields, ...timeoutFields, ...operations].find((field) => invalidBudgetField(config, field))

export function RunBudgetSettings({ config, change, focusRequest }: {
  config: GlobalConfiguration; change: (config: GlobalConfiguration) => void; focusRequest: { field: BudgetField } | null
}) {
  const id = useId()
  const [stopNotice, setStopNotice] = useState('')
  const invalidField = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!focusRequest) return
    const field = invalidField.current!
    field.scrollIntoView({ block: 'center' })
    field.querySelector('input')!.focus({ preventScroll: true })
  }, [focusRequest])
  const update = (field: BudgetField, value: string) => {
    const key = isOperation(field) ? 'operationTimeouts' : 'runBudget'
    const limits: Partial<Record<BudgetField, number>> = { ...config[key] }
    if (value === '') delete limits[field]
    else limits[field] = isCount(field) ? Number(value) : Math.round(Number(value) * 1000)
    const next = { ...config }
    if (Object.keys(limits).length) next[key] = limits
    else delete next[key]
    change(next)
  }
  const clearAll = () => {
    const next = { ...config }
    delete next.runBudget
    delete next.operationTimeouts
    change(next)
  }
  const activeCount = Object.keys(config.runBudget ?? {}).length + Object.keys(config.operationTimeouts ?? {}).length
  const hasInvalidFields = firstInvalidBudgetField(config) !== undefined
  const renderField = (field: BudgetField) => {
    const count = isCount(field)
    const value = isOperation(field) ? config.operationTimeouts?.[field] : config.runBudget?.[field]
    const invalid = invalidBudgetField(config, field)
    const errorId = `${id}-${field}-error`
    return <div key={field} ref={focusRequest?.field === field ? invalidField : undefined}>
      <label>{fieldLabel(field)}（{count ? '次' : '秒'}）<input type="number" min={count ? 1 : 0.001} max={count ? undefined : maxSeconds} step={count ? 1 : 0.001}
        placeholder="不限制" value={value === undefined ? '' : count ? value : value / 1000} onChange={(event) => update(field, event.target.value)}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} /></label>
      {invalid && <p id={errorId} role="alert" className="error-box mt-2">
        {fieldLabel(field)}{count ? '至少为 1，且必须是整数。' : `须在 0.001 到 ${maxSeconds} 秒之间。`}如不限制，请留空。
      </p>}
    </div>
  }
  return <>
    <div className="budget-summary-bar">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`ui-pill ${activeCount > 0 ? 'is-accent' : 'is-muted'}`}>
          {hasInvalidFields ? '有无效的限制' : activeCount > 0 ? `已启用 ${activeCount} 项限制` : '当前不限制'}
        </span>
        <span className="hint">{hasInvalidFields ? '修正字段后再保存。' : activeCount > 0 ? '保存后将作用于后续新启动的运行。' : '留空即不限制，运行期间随时可手动停止。'}</span>
      </div>
      {activeCount > 0 && <Button type="button" variant="secondary" className="budget-clear-button" onClick={clearAll}>清空全部限制</Button>}
    </div>
    <SettingsSection title="每次运行的总预算" aria-label="每次运行总预算">
      <p className="settings-description">每次运行独立计数。留空即不限制，长任务可能持续产生费用，可随时停止。</p>
      <div className="settings-field-grid">{totalFields.map(renderField)}</div>
    </SettingsSection>
    <SettingsSection title="单次操作超时" aria-label="单次操作超时">
      <p className="settings-description">分别限制一次模型请求和一次工具执行，留空即不限制。</p>
      <div className="settings-field-grid">{timeoutFields.map(renderField)}</div>
      <p className="hint">不设置超时可能一直等待，可手动停止。远端服务或网络仍可能自行断开连接。</p>
    </SettingsSection>
    <SettingsSection title="其他操作超时" aria-label="其他操作超时">
      <p className="settings-description">各项默认不限时。状态结算和本轮选项使用本轮剩余预算，不另设固定超时。</p>
      <div className="settings-field-grid">{operations.map(renderField)}</div>
      <div className="settings-inline-actions"><Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.stopRegexProcessing().then(
        () => setStopNotice('已停止正在处理和排队的正则批次。'), () => setStopNotice('未能停止正则处理。'),
      )}>停止正则处理</Button>{stopNotice && <span role="status" className="hint">{stopNotice}</span>}</div>
    </SettingsSection>
    <details className="settings-details">
      <summary>计数与超时规则</summary>
      <div className="grid gap-3 pt-3">
        <p>模型请求包含工具执行后的继续请求。工具调用按进入处理计数，包含拒绝、失败或取消的调用，批量调用逐个计数。运行时间包含等待授权。</p>
        <p>启用任意预算后，每次模型请求都会附带上限和当前用量。时间仅为请求发出时的快照。超限会报告具体原因，已发生的工具操作不会回滚。</p>
        <p>模型请求超时包含等待响应和流式输出，每次请求重新计时。工具执行超时从实际执行开始，不包含等待授权。手动停止和总运行预算仍有效。</p>
      </div>
    </details>
  </>
}
