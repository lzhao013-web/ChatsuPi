import { useId, useState } from 'react'
import { Check, Plus, Search, Trash2 } from 'lucide-react'
import type { GlobalUserPersona } from '@chatsupi/core/configuration'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './ModuleSettings'

export function PersonaSettings({ state, config, change }: ModuleSettingsProps) {
  const [selected, setSelected] = useState(state.session?.settings.userPersonaId ?? config.defaultUserPersonaId ?? config.personas[0]?.id ?? null)
  const [query, setQuery] = useState('')
  const descId = useId()
  const { ask, confirmDialog } = useConfirm()
  const persona = config.personas.find((item) => item.id === selected)
  const isDefault = !!persona && config.defaultUserPersonaId === persona.id
  const filterWords = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const visiblePersonas = filterWords.length
    ? config.personas.filter((item) => filterWords.every((word) => `${item.name} ${item.description}`.toLocaleLowerCase().includes(word)))
    : config.personas
  const update = (changes: Partial<GlobalUserPersona>) => change({ ...config, personas: config.personas.map((item) => item.id === selected ? { ...item, ...changes } : item) })
  const add = () => {
    const id = crypto.randomUUID()
    change({ ...config, personas: [...config.personas, { id, name: '新人设', description: '' }] })
    setSelected(id)
    setQuery('')
  }
  const remove = async () => {
    if (!persona) return
    if (!await ask({
      title: '删除用户人设？',
      description: `确定删除用户人设“${persona.name || '未命名人设'}”吗？`,
      impact: '保存全局设置后生效。被会话引用的人设需先调整相关会话。',
      confirmLabel: '删除用户人设',
      destructiveIcon: true,
    })) return
    const personas = config.personas.filter((item) => item.id !== selected)
    change({ ...config, personas, defaultUserPersonaId: config.defaultUserPersonaId === selected ? null : config.defaultUserPersonaId })
    setSelected(personas[0]?.id ?? null)
  }
  return <>
    <section className="settings-default-selection">
      <label>新会话默认用户人设<select value={config.defaultUserPersonaId ?? ''} onChange={(event) => change({ ...config, defaultUserPersonaId: event.target.value || null })}><option value="">不选择</option>{config.personas.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名人设'}</option>)}</select></label>
      <p className="hint">只用于之后创建的会话，已有会话保持原来的选择。</p>
    </section>
    <div className="persona-workbench">
      <aside className="persona-navigation" aria-label="用户人设列表">
        {(config.personas.length >= 6 || query.length > 0) && <label className="settings-inline-search persona-search">
          <Search size={13} aria-hidden="true" />
          <input type="search" aria-label="筛选用户人设" placeholder="筛选人设…" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>}
        <div className="persona-navigation-list">{visiblePersonas.map((item) => <button type="button" className="persona-nav-item" key={item.id} aria-pressed={item.id === selected} onClick={() => setSelected(item.id)}>
          <strong>{item.name || '未命名人设'}</strong><span>{item.id === config.defaultUserPersonaId ? '新会话默认' : '用户人设'}</span>
        </button>)}</div>
        {config.personas.length > 0 && visiblePersonas.length === 0 && <p className="hint mb-2 px-1">无匹配人设</p>}
        <button type="button" className="navigation-action" onClick={add}><Plus size={14} aria-hidden="true" />添加用户人设</button>
      </aside>
      {persona ? <section className="persona-editor" aria-label="人设内容" key={persona.id}>
        <div className="persona-editor-bar">
          {isDefault
            ? <span className="settings-status-pill is-accent"><Check size={12} aria-hidden="true" />当前为新会话默认</span>
            : <Button type="button" variant="secondary" className="persona-default-button" onClick={() => change({ ...config, defaultUserPersonaId: persona.id })}>设为新会话默认</Button>}
        </div>
        <label>用户称呼<input maxLength={120} value={persona.name} onChange={(event) => update({ name: event.target.value })} /></label>
        <div className="settings-textarea-field">
          <div className="settings-textarea-head">
            <label htmlFor={descId}>用户身份与背景</label>
            <span className="hint">{persona.description.length} 字</span>
          </div>
          <textarea id={descId} rows={8} value={persona.description} placeholder="希望模型了解的身份、背景或个人偏好" onChange={(event) => update({ description: event.target.value })} />
        </div>
        <p className="hint">会话选择这份人设，且实体装配并启用用户人设模块后，才会提供对应上下文。与某个实体的关系说明在实体模块中编辑。</p>
        <button type="button" className="text-button danger-button" onClick={() => void remove()}><Trash2 size={13} aria-hidden="true" />删除用户人设</button>
      </section> : <section className="settings-empty-state">
        <h4>{config.personas.length ? '选择一份用户人设' : '还没有用户人设'}</h4>
        <p>点击“添加用户人设”维护对话身份，之后在会话设置中选择使用。</p>
      </section>}
    </div>
    {confirmDialog}
  </>
}
