import { useId, useState } from 'react'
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

const memberImages = [
  { key: 'avatar', label: '头像' },
  { key: 'portrait', label: '立绘' },
  { key: 'background', label: '氛围背景' },
] as const

export function SceneMemberProfile({ entity, state, options, change, edit, focus, configure }: {
  configure: (connectionId: string) => void
  focus?: 'model' | 'avatar' | 'background'
  entity: Entity; state: ChatState; options: SceneOptions; change: (profile: MemberProfile) => void; edit: () => void
}) {
  const id = useId()
  const [reset, setReset] = useState(false)
  const profile = options.members?.[entity.id] ?? {}
  const member = sceneMember(entity, options)
  const model = state.global.models.find(m => m.id === profile.modelProfileId)
  const connection = state.global.connections.find(c => c.id === model?.connectionId)
  const patch = (p: MemberProfile) => change({ ...profile, ...p })
  const overrides = memberImages.filter(({ key }) => profile[key] !== undefined).map(({ label }) => label)
  const groups = new Set(Object.values(options.members ?? {}).map(item => item.group).filter(Boolean))
  return <>
    <SettingsSection aria-label={`${entity.name} · 场景内设置`}>
      <div className="settings-field-grid">
        <label>
          <span><span id={`${id}-name`}>场景内名称</span><small className="hint ml-2">留空跟随原实体</small></span>
          <input aria-labelledby={`${id}-name`} maxLength={120} value={profile.name ?? ''} placeholder={entity.name} onChange={e => patch({ name: e.target.value || undefined })} />
        </label>
        <label>
          <span><span id={`${id}-group`}>成员分组</span><small className="hint ml-2">仅用于查找和邀请，不发送给模型</small></span>
          <input aria-labelledby={`${id}-group`} maxLength={60} value={profile.group ?? ''} placeholder="选择或输入组名，留空不分组" list={`${id}-groups`} onChange={e => patch({ group: e.target.value || undefined })} />
        </label>
        <datalist id={`${id}-groups`}>{[...groups].map(group => <option key={group} value={group} />)}</datalist>
      </div>
      <label>
        <span><span id={`${id}-role`}>公开身份</span><small className="hint ml-2">成员在场时，发言者可见</small></span>
        <textarea aria-labelledby={`${id}-role`} rows={2} placeholder="在这个场景中担任什么角色？" value={profile.role ?? ''} onChange={e => patch({ role: e.target.value || undefined })} />
      </label>
    </SettingsSection>
    <SettingsSection title="发言与回复">
      <div className="settings-rows">
        <div>
          <label className="setting-row">成员发言模型<select data-settings-focus={focus === 'model' || undefined} value={profile.modelProfileId ?? ''} onChange={e => patch({ modelProfileId: e.target.value || undefined })}>
            <option value="">跟随会话模型</option><ModelOptions config={state.global} />
          </select></label>
          {profile.modelProfileId && <p className="hint mt-2">该模型会接收成员发言时的上下文。选人仍使用会话模型。</p>}
          {connection && connection.authMode !== 'none' && connection.vertex?.mode !== 'adc' && !state.connectionCredentials[connection.id] && <div className="settings-inline-alert" role="status">
            <span className="settings-inline-alert-copy">「{connection.name}」{connection.kind === 'chatgpt-subscription' ? '尚未登录 ChatGPT' : '尚未配置 API Key'}。</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => configure(connection.id)}>去配置凭据</Button>
          </div>}
        </div>
        <ReplyDisplayField value={profile.replyDisplayMode} entityDefault={resolveReplyDisplayMode(entity.replyDisplayMode)}
          change={(replyDisplayMode: ReplyDisplayMode | undefined) => patch({ replyDisplayMode })} />
      </div>
    </SettingsSection>
    <SettingsSection title="成员模块" action={<>
      {profile.instances && <button type="button" className="text-button" onClick={() => { patch({ instances: undefined }); setReset(true) }}>恢复实体装配</button>}
      <Button size="sm" variant="secondary" onClick={() => {
        if (!profile.instances) patch({ instances: instantiatePreset({ modules: templatesFromInstances(entity.instances) }) })
        edit()
      }}>{profile.instances ? '编辑成员模块' : '单独配置成员模块'}</Button>
    </>}>
      <p className="hint">{profile.instances ? `独立装配 ${profile.instances.length} 个模块，不再跟随原实体。` : reset ? '保存后恢复跟随原实体的模块装配。' : '跟随原实体。单独配置会复制模块及设置，不复制动态记忆和授权。'}</p>
    </SettingsSection>
    <div>
      <details className="settings-disclosure settings-fold" open={focus === 'avatar' || focus === 'background'}>
        <summary>头像、立绘与氛围背景<small>{overrides.length ? `单独设置：${overrides.join('、')}` : '跟随原实体'}</small></summary>
        <div className="entity-images flex-wrap mt-3">{memberImages.map(({ key, label }) => <div key={key} className="flex min-w-0 flex-[1_1_10rem] flex-col items-start gap-2">
          <ImagePicker focus={focus === key} shape={key} label={`成员${label}`} value={member.appearance?.[key] ?? null} change={id => patch({ [key]: id })} />
          {profile[key] !== undefined && <button className="text-button" type="button" onClick={() => patch({ [key]: undefined })}>恢复跟随实体</button>}
        </div>)}</div>
      </details>
      <details className="settings-disclosure settings-fold">
        <summary>成员图片素材<small>{profile.imageLibrary ? '独立素材库' : '跟随原实体'} · {member.imageLibrary?.length ?? 0} 张</small></summary>
        {!profile.imageLibrary && <p className="hint">修改后，本场景将使用独立素材库。</p>}
        <ImageLibrary assets={member.imageLibrary ?? []} change={imageLibrary => patch({ imageLibrary })} apply={(field, id) => patch({ [field]: id })} />
        {profile.imageLibrary && <button type="button" className="text-button" onClick={() => patch({ imageLibrary: undefined })}>恢复跟随实体素材库</button>}
      </details>
    </div>
  </>
}

export function sceneCatalog(modules: ModuleDescriptor[], members: { id: string; name: string }[] = []): ModuleDescriptor[] {
  return modules.filter(m => m.scenePolicy).map(module => {
    const m = module.sceneDefaultConfig ? { ...module, defaultConfig: module.sceneDefaultConfig, starts: undefined } : module
    if (m.fields.some(f => f.kind === 'data-table')) return { ...m, defaultConfig: { ...m.defaultConfig, scope: 'scene' },
      starts: m.starts?.map(start => ({ ...start, config: { ...start.config, scope: 'scene' } })),
      fields: m.fields.map(f => f.kind === 'data-table' ? { ...f, members } : f) }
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
