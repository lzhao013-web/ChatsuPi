import { useState } from 'react'
import type { GlobalConfiguration, GlobalConnection } from '@chatsupi/core/configuration'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'
import { ModelOptions } from './ModelOptions'

export function RemoveConnectionDialog({ config, connection, close, remove }: {
  config: GlobalConfiguration; connection: GlobalConnection; close: () => void; remove: (next: GlobalConfiguration) => void
}) {
  const [replacement, setReplacement] = useState('')
  const removedModels = config.models.filter(m => m.connectionId === connection.id)
  const ids = new Set(removedModels.map(m => m.id))
  const remaining = { ...config, connections: config.connections.filter(c => c.id !== connection.id), models: config.models.filter(m => !ids.has(m.id)) }
  const replacesDefault = ids.has(config.defaultModelProfileId)
  const affectedPresets = config.imagePresets?.filter(p => p.draftModelProfileId && ids.has(p.draftModelProfileId)) ?? []
  const needsReplacement = (replacesDefault && remaining.models.length > 0) || affectedPresets.length > 0
  const confirm = () => remove({ ...remaining,
    defaultModelProfileId: replacesDefault ? replacement : config.defaultModelProfileId,
    ...(config.modelPicker && { modelPicker: config.modelPicker.filter(m => !ids.has(m.modelProfileId)) }),
    ...(affectedPresets.length > 0 && { imagePresets: config.imagePresets!.map(p => p.draftModelProfileId && ids.has(p.draftModelProfileId) ? { ...p, draftModelProfileId: replacement } : p) }),
  })
  return <Dialog title="删除模型连接？" role="alertdialog" className="delete-confirmation" onClose={close} footer={<div className="app-dialog-actions">
    <Button type="button" variant="secondary" onClick={close}>取消</Button>
    <Button type="button" variant="danger" disabled={needsReplacement && !replacement} onClick={confirm}>删除连接</Button>
  </div>}>
    <p>删除连接「{connection.name || '未命名连接'}」{removedModels.length ? `及其全部 ${removedModels.length} 个模型配置` : ''}？</p>
    {removedModels.length > 0 && <ul className="delete-session-list" aria-label="一并删除的模型配置">{removedModels.map(m => <li key={m.id}>{m.name || m.modelId}</li>)}</ul>}
    {removedModels.length > 0 && !remaining.models.length && <p>保存后将清空新会话默认模型，重新接入前仍可离线练习。</p>}
    {needsReplacement && <div className="delete-impact grid gap-2">
      {replacesDefault && <p>新会话默认模型需要更换。</p>}
      {affectedPresets.length > 0 && <p>以下绘图预设的画面描述模型也将改用所选模型：{affectedPresets.map(p => p.name).join('、')}。</p>}
      <label>替代模型<select value={replacement} onChange={e => setReplacement(e.target.value)}><option value="" disabled>请选择替代模型</option><ModelOptions config={remaining} /></select></label>
    </div>}
    <p className="hint mt-3">保存全局设置后生效。若已有会话使用这些模型，保存时需为会话选择替代模型。历史记录不变。</p>
  </Dialog>
}
