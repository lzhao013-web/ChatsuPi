import { useState } from 'react'
import { sceneMember, type ChatState, type Entity, type MemberProfile, type ModuleInstance, type SceneOptions } from '@chatsupi/core/chat-contracts'
import { instantiatePreset, templatesFromInstances } from '@chatsupi/core/presets'
import { statusPanelModuleId, statusStyleEntry } from '@chatsupi/core/status-panel'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { SettingsSection } from '../components/ui/settings'
import { Button } from '../components/ui/button'
import { ImagePicker } from './Appearance'
import { ImageLibrary } from './ImageLibrary'
import { PaletteSettings } from './settings/PaletteSettings'
import { resolveReplyDisplayMode, type ReplyDisplayMode } from '@chatsupi/core/configuration'
import { ReplyDisplayField } from './ReplyDisplayField'
import { ModelOptions } from './ModelOptions'

export function SceneAppearance({ options, change, global }: { options: SceneOptions; change: (patch: SceneOptions) => void; global: ChatState['global'] }) {
  const appearance = options.appearance ?? { avatar: null, cover: null }
  const assets = options.imageLibrary ?? []
  return <>
    <SettingsSection title="场景画面">
      <div className="entity-images">
        <ImagePicker label="主页封面" shape="background" value={appearance.cover} change={cover => change({ appearance: { ...appearance, cover } })} />
        <ImagePicker label="默认会话背景" shape="background" value={appearance.background ?? null} change={background => change({ appearance: { ...appearance, background } })} />
      </div>
      <p className="hint">只想给一段对话换背景？打开那段对话，点「会话设置 → 对话显示」。</p>
      <label>成员立绘<select value={options.stage ?? 'off'} onChange={e => change({ stage: e.target.value as SceneOptions['stage'] })}>
        <option value="off">不显示</option><option value="sides">两侧排列</option><option value="focus">聚焦发言者</option>
      </select></label>
      <p className="hint">立绘按本场成员顺序排列。打开侧栏或宽度不足时自动收起，不改变成员的在场状态。</p>
      <details className="settings-disclosure settings-fold"><summary>图片素材 · {assets.length} 张</summary>
        <ImageLibrary scene assets={assets} change={imageLibrary => change({ imageLibrary })} apply={(field, id) => change({ appearance: { ...appearance, [field === 'portrait' ? 'cover' : 'background']: id } })} />
      </details>
    </SettingsSection>
    <PaletteSettings palette={appearance.palette} inherited={global.appearance?.palette} setPalette={palette => change({ appearance: { ...appearance, palette } })} />
  </>
}

export function SceneMemberProfile({ entity, state, options, change, edit }: {
  entity: Entity; state: ChatState; options: SceneOptions; change: (profile: MemberProfile) => void; edit: () => void
}) {
  const [reset, setReset] = useState(false)
  const profile = options.members?.[entity.id] ?? {}
  const member = sceneMember(entity, options)
  const patch = (p: MemberProfile) => change({ ...profile, ...p })
  return <SettingsSection title={`${entity.name} · 场景内设置`}>
    <p className="hint">仅影响本场景。留空的名称和未单独设置的图片跟随原实体。</p>
    <div className="settings-field-grid">
      <label>场景内名称<input maxLength={120} value={profile.name ?? ''} placeholder={entity.name} onChange={e => patch({ name: e.target.value || undefined })} /></label>
      <label>成员发言模型<select value={profile.modelProfileId ?? ''} onChange={e => patch({ modelProfileId: e.target.value || undefined })}>
        <option value="">跟随会话模型</option><ModelOptions config={state.global} />
      </select></label>
    </div>
    <label>成员分组<input maxLength={60} value={profile.group ?? ''} placeholder="选择或输入组名，留空不分组" list="scene-member-groups" onChange={e => patch({ group: e.target.value || undefined })} /></label>
    <datalist id="scene-member-groups">{[...new Set(Object.values(options.members ?? {}).map(item => item.group).filter(Boolean))].map(group => <option key={group} value={group} />)}</datalist>
    <p className="hint">仅用于查找和整组邀请，不发送给模型。</p>
    <label>公开身份<textarea rows={2} placeholder="在这个场景中担任什么角色？" value={profile.role ?? ''} onChange={e => patch({ role: e.target.value || undefined })} /></label>
    <p className="hint">身份只在该成员在场时提供给本场发言者。指定模型会接收发言时的上下文，不影响选人模型。</p>
    <div className="entity-images">{(['avatar', 'portrait', 'background'] as const).map(key => <div key={key}>
      <ImagePicker shape={key} label={key === 'avatar' ? '成员头像' : key === 'portrait' ? '成员立绘' : '成员氛围背景'} value={member.appearance?.[key] ?? null} change={id => patch({ [key]: id })} />
      {profile[key] !== undefined && <button className="text-button" type="button" onClick={() => patch({ [key]: undefined })}>恢复跟随实体</button>}
    </div>)}</div>
    <details className="settings-disclosure settings-fold"><summary>成员图片素材 · {member.imageLibrary?.length ?? 0} 张</summary>
      <p className="hint">{profile.imageLibrary ? '本场景使用独立素材库。' : '当前跟随实体。修改后，本场景将使用独立素材库。'}</p>
      <ImageLibrary assets={member.imageLibrary ?? []} change={imageLibrary => patch({ imageLibrary })} apply={(field, id) => patch({ [field]: id })} />
      {profile.imageLibrary && <button type="button" className="text-button" onClick={() => patch({ imageLibrary: undefined })}>恢复跟随实体素材库</button>}
    </details>
    <ReplyDisplayField value={profile.replyDisplayMode} entityDefault={resolveReplyDisplayMode(entity.replyDisplayMode)}
      change={(replyDisplayMode: ReplyDisplayMode | undefined) => patch({ replyDisplayMode })} />
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" onClick={() => {
        if (!profile.instances) patch({ instances: instantiatePreset({ modules: templatesFromInstances(entity.instances) }) })
        edit()
      }}>{profile.instances ? '编辑成员模块' : '单独配置成员模块'}</Button>
      {profile.instances && <button type="button" className="text-button" onClick={() => { patch({ instances: undefined }); setReset(true) }}>恢复实体装配</button>}
    </div>
    <p className="hint">{profile.instances ? `本场景独立装配 ${profile.instances.length} 个模块，不再跟随原实体的模块修改。` : reset ? '保存后恢复跟随原实体的模块装配。' : '当前跟随实体。单独配置会复制整套装配，不复制动态记忆和授权。'}</p>
  </SettingsSection>
}

export function sceneCatalog(modules: ModuleDescriptor[]): ModuleDescriptor[] {
  return modules.filter(m => m.scenePolicy).map(module => {
    const m = module.sceneDefaultConfig ? { ...module, defaultConfig: module.sceneDefaultConfig, starts: undefined } : module
    if (m.memoryBook) return { ...m, fields: m.fields.filter(f => f.key !== 'scope'), hints: ['条目对本场景所有成员和会话共享。初始条目只在首次装配时使用。'], description: '在本场景的所有会话和成员间共享笔记。' }
    if (m.moduleId === statusPanelModuleId) return { ...m, description: '可与成员面板一起使用。每块面板分别设置公共字段和成员字段，跨会话保存。' }
    if (m.scenePolicy === 'separate') return { ...m, description: '切换公共背景、配色和特效。立绘与动作由成员自己的规则决定。' }
    return m
  })
}

export function sceneFields(state: ChatState, instances: ModuleInstance[]) {
  return instances.flatMap(i => {
    if (i.moduleId !== statusPanelModuleId || typeof i.config.styleId !== 'string') return []
    const binding = statusStyleEntry(state.global.statusPanels ?? [], i.config.styleId)
    return binding ? [{ instanceId: i.instanceId, name: i.name === '状态面板' ? binding.style.name : i.name, fields: binding.group.fields }] : []
  })
}
