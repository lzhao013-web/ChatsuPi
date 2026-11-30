import { useEffect, useRef, useState } from 'react'
import { mediaModelTarget, type MediaModel, type MediaModelTarget } from '@chatsupi/core/media-models'
import { Button } from '../../components/ui/button'
import { Dialog } from '../../components/ui/dialog'
import { imageServices, type ImagePreset } from '@chatsupi/core/illustration'
import { ResourceItem } from '../../components/ui/settings'

export function DrawingModelDiscovery({ preset, current, pendingKey = false, choose }: {
  preset: Exclude<ImagePreset, { service: 'comfy' }>; current: string; pendingKey?: boolean; choose: (id: string) => void
}) {
  const target: MediaModelTarget = preset.service === 'compatible' ? { kind: 'drawing', provider: preset.service, baseUrl: preset.baseUrl } : { kind: 'drawing', provider: preset.service }
  return <MediaModelDiscovery key={`${preset.id}:${preset.service === 'compatible' ? preset.baseUrl : preset.service}`} target={target} current={current} name={imageServices[preset.service]} pendingKey={pendingKey && preset.service !== 'qwen'} choose={choose} />
}

export function MediaModelDiscovery({ target, current, name, pendingKey, choose }: {
  target: MediaModelTarget; current: string; name: string; pendingKey: boolean; choose: (id: string) => void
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
  return <div><Button type="button" variant="secondary" disabled={disabled} onClick={() => void load()}>获取模型列表</Button>
    {disabled && <p className="hint">{pendingKey ? '先保存此服务凭据再获取列表。' : target.provider === 'comfy' ? '请先填写有效的本机端口。' : '请先填写有效的服务根地址。'}</p>}
    {open && <Dialog title={`${name} · 模型列表`} className="context-compact-dialog" closeLabel="关闭模型列表" onClose={close}>
      {error ? <><p className="error-box" role="alert">{error}</p><Button type="button" variant="secondary" onClick={() => void load()}>重新获取</Button></>
        : models === null ? <p className="hint" role="status">正在获取模型列表…</p> : <div className="grid gap-2">
          {models.length > 0 && <label>搜索模型<input value={filter} placeholder="输入模型名称或 ID" onChange={e => setFilter(e.target.value)} /></label>}
          {target.provider === 'qwen' && <p className="hint">来自阿里云公开的 Token Plan 图像模型表。可用范围取决于你的套餐。</p>}
          {(target.provider === 'compatible' || target.provider === 'local') && <p className="hint">此目录不区分用途，请选择支持{target.kind === 'speech' ? '语音合成' : '图像生成'}接口的模型。</p>}
          {current && !models.some(m => m.id === current) && <p className="hint">当前模型 {current} 未在本次结果中列出，已保留。</p>}
          <p className="hint" role="status">{!models.length ? '目录中没有匹配当前接口的模型。' : !matches.length ? '没有匹配的模型。' : matches.length > 60 ? `共 ${matches.length} 项，显示前 60 项。请搜索以缩小范围。` : `共 ${matches.length} 项`}</p>
          {[...matches.filter(m => !m.unavailable), ...matches.filter(m => m.unavailable)].slice(0, 60).map(m => <ResourceItem key={m.id} disabled={!!m.unavailable} aria-current={m.id === current}
            className={m.unavailable ? 'opacity-100! text-muted-foreground' : ''} onClick={() => { choose(m.id); close() }}>
            <strong>{m.name}</strong>{m.name !== m.id && <small>{m.id}</small>}{m.unavailable && <small>{m.unavailable}</small>}
          </ResourceItem>)}
        </div>}
    </Dialog>}
  </div>
}
