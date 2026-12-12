import { useId, type ReactNode } from 'react'
import { Copy, Library } from 'lucide-react'
import { characterConfigSchema, characterProfileId, type CharacterProfile } from '@chatsupi/core/character'
import type { ModuleDescriptor } from '@chatsupi/core/preset-contracts'
import { ExportCharacter } from './NativeFiles'
import { useConfirm } from '../components/ui/confirm-dialog'
import { Button } from '../components/ui/button'

export type StoreCharacter = (profile: CharacterProfile, select: () => void) => void
export function profileLabel(profile: CharacterProfile, library: CharacterProfile[]) {
  const name = profile.config.name || '未命名角色'
  return library.filter((item) => (item.config.name || '未命名角色') === name).length > 1 ? `${name} · ${profile.id.slice(0, 8)}` : name
}

export function CharacterSource({ descriptor, config, library, mode, store, change, children, hasError }: {
  descriptor: ModuleDescriptor; config: Record<string, unknown>; library: CharacterProfile[]; mode: 'entity' | 'preset'
  store: StoreCharacter; change: (config: Record<string, unknown>) => void; children: ReactNode; hasError: boolean
}) {
  const { ask, confirmDialog } = useConfirm()
  const hint = useId(), id = characterProfileId(descriptor, config)
  const profile = id ? library.find((item) => item.id === id) : undefined
  const local = id ? undefined : characterConfigSchema.safeParse(config)
  const exportConfig = profile?.config ?? (local?.success ? local.data : undefined)
  const owner = mode === 'entity' ? '实体' : '预设'
  return <>
    <div className="settings-field-with-action character-source" data-local={!id || undefined}>
      <div className="settings-field-with-action-row">
        <label>设定来源<select aria-describedby={hint} value={id ?? ''} onChange={(event) => change({ profileId: event.target.value })}>
          <option value="" disabled>本地设定</option>
          {id && !profile && <option value={id} disabled>所选设定不存在</option>}
          {!!library.length && <optgroup label="角色设定库">{library.map((item) => <option key={item.id} value={item.id}>{profileLabel(item, library)}</option>)}</optgroup>}
        </select></label>
        {id ? <Button type="button" variant="secondary" onClick={() => change(structuredClone(profile?.config ?? descriptor.defaultConfig))}>
          <Copy size={14} aria-hidden="true" />{profile ? '复制到本地编辑' : '重新填写本地设定'}
        </Button> : <Button type="button" variant="quiet" disabled={!local?.success} onClick={async () => {
          if (!local?.success || !await ask({
            title: '存入角色设定库？',
            description: '将立即创建一份共享设定，关闭编辑器不会撤销入库。',
            impact: `保存${owner}后才会绑定这份设定，之后跟随设定库更新。`,
            confirmLabel: '存入并选用', tone: 'primary',
          })) return
          const profileId = crypto.randomUUID()
          store({ id: profileId, config: local.data }, () => change({ profileId }))
        }}><Library size={14} aria-hidden="true" />存入库并选用</Button>}
      </div>
      {local && !local.success && <p className="error-box" role="alert">本地设定包含无效字段，修正后才能存入库。</p>}
      <p id={hint} className={!id ? 'sr-only' : profile ? 'hint' : 'error-box'}>{id ? profile ? '跟随角色设定库更新。复制到本地后可以独立修改。' : '引用的角色设定不存在，请重新选择或填写本地设定。'
        : `直接保存只修改当前${owner}。存入库会立即创建共享设定，再保存${owner}即可绑定。`}</p>
    </div>
    {profile ? <details className="settings-disclosure mt-3" open={hasError || undefined}><summary>查看共享设定</summary>{children}</details> : !id && children}
    {exportConfig && <div className="character-export"><ExportCharacter config={exportConfig} /></div>}
    {confirmDialog}
  </>
}
