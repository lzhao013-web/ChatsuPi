import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection } from '../../components/ui/settings'
import { useId, useState } from 'react'
import { Check, Search } from 'lucide-react'
import type { GlobalUserPersona } from '@chatsupi/core/configuration'
import { Button } from '../../components/ui/button'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './module-settings-props'

export function PersonaSettings({ state, config, change }: ModuleSettingsProps) {
  const [selected, setSelected] = useState<string | null>(null)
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
    setSelected(null)
  }
  return <>
    {!persona && <section className="settings-default-selection">
      <label className="setting-row">新会话默认用户人设<select value={config.defaultUserPersonaId ?? ''} onChange={(event) => change({ ...config, defaultUserPersonaId: event.target.value || null })}><option value="">不选择</option>{config.personas.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名人设'}</option>)}</select></label>
      <p className="hint">只用于之后创建的会话，已有会话保持原来的选择。</p>
    </section>}
    <ResourceBrowser label="用户人设列表" library="用户人设列表" back={persona && (() => setSelected(null))}
      tools={(config.personas.length >= 6 || query.length > 0) && <label className="ui-search persona-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" aria-label="筛选用户人设" placeholder="筛选人设…" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>}
      items={visiblePersonas.map((item) => <ResourceLink key={item.id} onClick={() => setSelected(item.id)}>
        <strong>{item.name || '未命名人设'}{item.id === config.defaultUserPersonaId && <span className="ui-pill is-accent ml-2">新会话默认</span>}
          {item.id === state.session?.settings.userPersonaId && <span className="hint ml-2">当前会话</span>}</strong>
        <small>{item.description.trim() || '尚未填写身份与背景'}</small>
      </ResourceLink>)} actions={persona ? config.personas.length > 1 && <ResourceSwitcher label="切换用户人设" value={persona.id} select={setSelected}>
        {config.personas.map((item) => <option key={item.id} value={item.id}>{item.name || '未命名人设'}</option>)}
      </ResourceSwitcher> : <ResourceAdd onClick={add}>添加用户人设</ResourceAdd>}>
      {persona ? <SettingsSection title="人设详情" aria-label="人设内容" key={persona.id} action={isDefault
        ? <span className="ui-pill is-accent"><Check size={12} aria-hidden="true" />当前为新会话默认</span>
        : <Button type="button" variant="secondary" className="persona-default-button" onClick={() => change({ ...config, defaultUserPersonaId: persona.id })}>设为新会话默认</Button>}>
        <label>用户称呼<input maxLength={120} value={persona.name} onChange={(event) => update({ name: event.target.value })} /></label>
        <div className="settings-textarea-field">
          <div className="settings-textarea-head">
            <label htmlFor={descId}>用户身份与背景</label>
            <span className="hint">{persona.description.length} 字</span>
          </div>
          <textarea id={descId} rows={8} value={persona.description} placeholder="希望模型了解的身份、背景或个人偏好" onChange={(event) => update({ description: event.target.value })} />
        </div>
        <p className="hint">会话选择这份人设，且实体装配并启用用户人设模块后，才会提供对应上下文。与某个实体的关系说明在实体模块中编辑。</p>
        <div className="settings-danger-zone">
          <span className="hint">被会话引用的人设须先在对应会话中更换。</span>
          <ResourceRemove onClick={() => void remove()}>删除用户人设</ResourceRemove>
        </div>
      </SettingsSection> : config.personas.length ? !visiblePersonas.length && <p className="hint">无匹配人设</p> : <section className="settings-empty-state">
        <h4>还没有用户人设</h4>
        <p>点击“添加用户人设”维护对话身份，之后在会话设置中选择使用。</p>
      </section>}
    </ResourceBrowser>
    {confirmDialog}
  </>
}
