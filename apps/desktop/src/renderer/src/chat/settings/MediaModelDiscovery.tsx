import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import { mediaModelTarget, type MediaModel, type MediaModelTarget } from '@chatsupi/core/media-models'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { imageServices, type ImagePreset, type ModelCatalog } from '@chatsupi/core/illustration'
import { ResourceItem } from '../../components/ui/settings'

export function DrawingModelDiscovery({ preset, current, pendingKey = false, choose, field }: {
  preset: Exclude<ImagePreset, { service: 'comfy' }>; current: string; pendingKey?: boolean; choose: (id: string, catalog?: ModelCatalog) => void; field: ReactNode
}) {
  if (preset.service === 'webui' || preset.service === 'fal' || preset.service === 'bfl' || preset.service === 'replicate' || preset.service === 'dashscope' || preset.service === 'novelai') return field
  const target: MediaModelTarget = preset.service === 'compatible' ? { kind: 'drawing', provider: preset.service, baseUrl: preset.baseUrl, ...(preset.protocol === 'gemini' && { gemini: true }) } : { kind: 'drawing', provider: preset.service }
  return <MediaModelDiscovery key={`${preset.id}:${preset.service === 'compatible' ? preset.baseUrl : preset.service}`} target={target} current={current} name={imageServices[preset.service]} pendingKey={pendingKey && preset.service !== 'qwen'} choose={choose} field={field} />
}

export function MediaModelDiscovery({ target, current, name, pendingKey, choose, field }: {
  target: MediaModelTarget; current: string; name: string; pendingKey: boolean; choose: (id: string, catalog?: ModelCatalog, speechCatalog?: MediaModel['speechCatalog']) => void; field?: ReactNode
}) {
  const active = useRef<string | null>(null)
  const [open, setOpen] = useState(false), [filter, setFilter] = useState('')
  const [models, setModels] = useState<MediaModel[] | null>(null), [error, setError] = useState('')
  function cancel() {
    const id = active.current
    active.current = null
    if (id) void window.chatsupiMediaModels.cancel(id).catch(() => {})
  }
  useEffect(() => cancel, [])
  function close() { cancel(); setOpen(false) }
  async function load() {
    const id = crypto.randomUUID(); active.current = id
    setModels(null); setError(''); setFilter(''); setOpen(true)
    try {
      const result = await window.chatsupiMediaModels.list(id, target)
      if (active.current === id) setModels(result)
    } catch (e) { if (active.current === id) setError((e as Error).message) }
    finally { if (active.current === id) active.current = null }
  }
  const query = filter.trim().toLowerCase(), matches = models?.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(query)) ?? []
  const disabled = pendingKey || !mediaModelTarget.safeParse(target).success
  const trigger = <Button type="button" variant="secondary" className="justify-self-start" disabled={disabled} onClick={() => void load()}>获取模型列表</Button>
  return <div className="settings-field-with-action">
    {field ? <div className="settings-field-with-action-row">{field}{trigger}</div> : trigger}
    {disabled && <p className="hint">{pendingKey ? '先保存此服务凭据再获取列表。' : target.provider === 'comfy' ? '请先填写有效的本机端口。' : '请先填写有效的服务根地址。'}</p>}
    {open && <Dialog title={`${name} · 模型列表`} className="context-compact-dialog" closeLabel="关闭模型列表" closeOnBackdrop onClose={close}
      footer={<div className="app-dialog-actions"><Button type="button" variant="secondary" onClick={close}>关闭</Button></div>}>
      {error ? <><p className="error-box" role="alert">{error}</p><Button type="button" variant="secondary" onClick={() => void load()}>重新获取</Button></>
        : models === null ? <p className="hint" role="status">正在获取模型列表…</p> : <div className="grid gap-2">
          {models.length > 0 && <label className="ui-search"><Search size={14} aria-hidden="true" />
            <input type="search" aria-label="搜索模型" value={filter} placeholder="输入模型名称或 ID" onChange={e => setFilter(e.target.value)} />
          </label>}
          {target.provider === 'openrouter' && <p className="hint">选择模型时读取目录列出的能力。已设置的参数和自定义规则不会被改写。</p>}
          {target.provider === 'qwen' && <p className="hint">来自阿里云公开的 Token Plan 图像模型表。可用范围取决于你的套餐。</p>}
          {(target.provider === 'compatible' || target.provider === 'local') && <p className="hint">此目录不区分用途，请选择支持{target.kind === 'speech' ? '语音合成' : '图像生成'}接口的模型。</p>}
          {current && !models.some(m => m.id === current) && <p className="hint">当前模型 {current} 未在本次结果中列出，已保留。</p>}
          <p className="hint" role="status">{!models.length ? '目录中没有匹配当前接口的模型。' : !matches.length ? '没有匹配的模型。' : matches.length > 60 ? `共 ${matches.length} 项，显示前 60 项。请搜索以缩小范围。` : `共 ${matches.length} 项`}</p>
          {[...matches.filter(m => !m.unavailable), ...matches.filter(m => m.unavailable)].slice(0, 60).map(m => <ResourceItem key={m.id} disabled={!!m.unavailable} aria-current={m.id === current}
            className={m.unavailable ? 'opacity-100! text-muted-foreground' : ''} onClick={() => { choose(m.id, m.catalog, m.speechCatalog); close() }}>
            <strong>{m.name}</strong>{m.name !== m.id && <small>{m.id}</small>}{m.unavailable && <small>{m.unavailable}</small>}
          </ResourceItem>)}
        </div>}
    </Dialog>}
  </div>
}
