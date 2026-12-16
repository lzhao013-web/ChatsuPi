import { useState } from 'react'
import { Search } from 'lucide-react'
import { characterConfigSchema } from '@chatsupi/core/character'
import { ResourceAdd, ResourceBrowser, ResourceLink, ResourceRemove, ResourceSwitcher, SettingsSection } from '../../components/ui/settings'
import { useConfirm } from '../../components/ui/confirm-dialog'
import { ExportCharacter, ImportNative } from '../NativeFiles'
import { ModuleForm } from '../ModuleForms'
import { profileLabel } from '../CharacterSource'
import type { ModuleSettingsProps } from './module-settings-props'

export function CharacterSettings({ state, config, change }: ModuleSettingsProps) {
  const library = config.characterProfiles ?? []
  const descriptor = state.modules.find((item) => item.configLibrary === 'characterProfiles')!
  const [selected, select] = useState(''), [query, setQuery] = useState('')
  const { ask, confirmDialog } = useConfirm()
  const profile = library.find((item) => item.id === selected)
  const profiles = library.map(item => ({ id: item.id, label: profileLabel(item, library), description: item.config.description }))
  const search = query.trim().toLocaleLowerCase()
  const visible = profiles.filter(item => item.label.toLocaleLowerCase().includes(search))
  const add = () => {
    const id = crypto.randomUUID()
    change({ ...config, characterProfiles: [...library, { id, config: characterConfigSchema.parse(descriptor.defaultConfig) }] })
    select(id)
  }
  const remove = async () => {
    if (!profile || !await ask({ title: '删除角色设定？', description: `确定从库中删除「${profileLabel(profile, library)}」吗？`,
      impact: '保存后生效。正在使用这份设定的实体或预设须先更换设定或复制到本地。', confirmLabel: '删除角色设定', destructiveIcon: true })) return
    const remaining = library.filter((item) => item.id !== profile.id)
    change({ ...config, characterProfiles: remaining }); select('')
  }
  return <>
    <ResourceBrowser label="角色设定列表" library="角色设定库" back={profile && (() => select(''))}
      tools={(library.length >= 6 || query) && <label className="ui-search settings-inline-search">
        <Search size={14} aria-hidden="true" /><input type="search" aria-label="筛选角色设定" placeholder="搜索角色名称…" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>}
      items={visible.map(item => <ResourceLink key={item.id} onClick={() => select(item.id)}>
        <strong>{item.label}</strong><small>{item.description.trim() || '尚未填写身份与人设'}</small>
      </ResourceLink>)}
      actions={profile ? profiles.length > 1 && <ResourceSwitcher label="切换角色设定" value={selected} select={select}>
        {profiles.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </ResourceSwitcher> : <div className="settings-inline-actions">
        <ResourceAdd onClick={add}>添加角色设定</ResourceAdd>
        <ImportNative format="chatsupi.character" label="导入角色设定" adopt={({ content }) => {
          const id = crypto.randomUUID()
          change({ ...config, characterProfiles: [...library, { id, config: content }] }); select(id)
        }} />
      </div>}>
      {profile ? <SettingsSection key={profile.id} title="设定详情" action={<ExportCharacter config={profile.config} />}>
        <div><ModuleForm descriptor={descriptor} config={profile.config} bindings={[]} global={config} change={(values) => change({
          ...config, characterProfiles: library.map((item) => item.id === profile.id ? { ...profile, config: characterConfigSchema.parse(values) } : item),
        })} /></div>
        <div className="settings-danger-zone">
          <span className="hint">删除前会检查是否有实体或预设正在引用这份设定。</span>
          <ResourceRemove onClick={() => void remove()}>删除角色设定</ResourceRemove>
        </div>
      </SettingsSection> : library.length ? !visible.length && <p className="hint">没有匹配的角色设定</p> : <section className="settings-empty-state">
        <h4>还没有共享角色设定</h4><p>在这里添加角色，或在实体和预设的「角色设定」中把本地设定存入库。</p>
      </section>}
    </ResourceBrowser>
    {confirmDialog}
  </>
}
