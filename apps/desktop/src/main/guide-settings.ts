import { z } from 'zod'
import { visualDesignShape, type VisualTrialData } from '@chatsupi/core/visuals'
import { inspectVisualLink, prepareVisualLink } from './guide-visuals'
import { zhCN } from 'zod/locales'
import { modelRemovalImpact, moduleRemovalImpact } from '@chatsupi/core/configuration-impact'
import { chatCommandSchema, type ChatCommand, type Session } from '@chatsupi/core/chat-contracts'
import { globalConfigurationSchema, sessionSettingsSchema } from '@chatsupi/core/configuration'
import { presetContentSchema } from '@chatsupi/core/preset-contracts'
import type { ChatStore } from '@chatsupi/core/chat-store'
import { ToolError, type ModuleRegistry } from '@chatsupi/core/modules'
import { validateStatusPanelDesigns } from '@chatsupi/core/chat'
import { statusPanelLibraryAuthoringSchema } from '@chatsupi/core/status-panel'
import { sessionSettingActions, type SettingsAccess, type SettingsScope } from '@chatsupi/modules'
import { fieldAt, fieldLookupHint, jsonValue, listing, patchSettings, record } from './settings-path'

const scopeNames = { global: '全局', entity: '实体', scene: '场景', session: '会话', preset: '预设' }
function without<T>(shape: Record<string,T>, ...keys: string[]) { return Object.fromEntries(Object.entries(shape).filter(([k]) => !keys.includes(k))) }
function commandShape(type: ChatCommand['type']): Record<string,z.ZodType> { return chatCommandSchema.options.find(s => s.shape.type.value === type)!.shape }
const shapes: Record<SettingsScope, Record<string,z.ZodType>> = {
  global: without(globalConfigurationSchema.shape, 'revision', 'schemaVersion'),
  entity: { ...without(commandShape('entity.save'), 'id', 'type', 'revision', 'confirmedRemovedIds', 'confirmedSessionIds'), pinned: z.boolean() },
  scene: without(commandShape('scene.save'), 'type', 'revision', 'id'), preset: without(presetContentSchema.shape, 'importSource'), session: sessionSettingsSchema.in.shape,
}
function checked<T extends ChatCommand['type']>(input: { type: T } & Record<string,unknown>): Extract<ChatCommand, { type: T }> {
  const parsed = chatCommandSchema.safeParse(input, { error: zhCN().localeError })
  if (!parsed.success) throw new ToolError(parsed.error.issues.map(i => `${i.path.join('.') || '设置'}：${i.message}`).join('\n'))
  return parsed.data as Extract<ChatCommand, { type: T }>
}
const schemaOf = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' })

const memberPaths = ['context', 'tools', 'toolGroups'] as const
type MemberPath = typeof memberPaths[number]
const isMemberPath = (path: string): path is MemberPath => memberPaths.some(field => field === path)

export function guideSettings(store: ChatStore, registry: ModuleRegistry,
  session: (id: string, memberId?: string) => Session,
  readMemberSettings: (session: Session, field: MemberPath) => unknown,
  save: (c: ChatCommand) => Promise<unknown> | unknown): SettingsAccess {
  const sceneNames = () => new Map(store.scenes.groups().map(s => [s.id, s.name || s.memberIds.map(id => store.configs.readEntity(id).name).join('、')]))
  function sessionCatalogue() {
    const scenes = sceneNames()
    return store.sessions().map(s => ({ id: s.id, name: s.title, kind: s.kind, hint: scenes.get(s.sceneId) ?? store.configs.readEntity(s.entityId).name }))
  }
  function catalogue(scope: Exclude<SettingsScope,'global'>) {
    if (scope === 'entity') return store.entityCatalog().entities.map(({ id, name }) => ({ id, name }))
    if (scope === 'preset') return store.configs.presets().presets.map(({ id, name }) => ({ id, name }))
    if (scope === 'scene') return Array.from(sceneNames(), ([id, name]) => ({ id, name }))
    return sessionCatalogue()
  }
  function snapshot(scope: SettingsScope, id: string): { version: number; label: string; fields: Record<string,unknown> } {
    if (scope === 'global') { const global = store.configs.global(); return { version: global.revision, label: '全局设置', fields: without<unknown>(global, 'revision', 'schemaVersion') } }
    if (scope === 'session') { const s = session(id); return { version: s.version, label: `会话「${s.title}」`, fields: { ...s.settings } } }
    if (scope === 'scene') { const { revision, name, background, memberIds } = store.scenes.group(id); return { version: revision, label: `场景「${name || memberIds.map(i => store.configs.readEntity(i).name).join('、')}」`, fields: { name, background, memberIds } } }
    if (scope === 'entity') { const e = store.entity(id); return { version: e.revision, label: `实体「${e.name}」`, fields: { ...without<unknown>({ ...e }, 'revision', 'id'), pinned: store.pinnedEntityIds().includes(id) } } }
    const preset = store.configs.presets().presets.find(p => p.id === id)
    if (!preset) throw new ToolError('预设不存在。')
    return { version: preset.revision, label: `预设「${preset.name}」`, fields: { name: preset.name, description: preset.description, modules: preset.modules } }
  }
  function prepared(command: ChatCommand, text: string, guard?: () => void) {
    return { text, apply: async () => { guard?.(); await save(command) } }
  }
  function memberTarget(s: Session, memberScoped: boolean, memberId?: string): string | undefined {
    if (memberId !== undefined && (!memberScoped || !s.scene)) throw new ToolError('这项查询或操作不接受 memberId。单聊和整场设置请省略此字段。')
    if (!memberScoped || !s.scene) return undefined
    if (!memberId) throw new ToolError('请先查询 session / roster，再指定要操作的成员 memberId。')
    if (!s.scene.memberIds.includes(memberId)) throw new ToolError('指定成员不在这段多人会话中，请重新查询成员名单。')
    return memberId
  }
  function actionSession(id: string, memberScoped: boolean, memberId?: string): Session {
    const current = session(id), member = memberTarget(current, memberScoped, memberId)
    return member && member !== current.entityId ? session(id, member) : current
  }
  return {
    readMember({ scope, mode, target, path: [first], memberId }) {
      const memberScoped = scope === 'session' && mode !== 'schema' && isMemberPath(first)
      if (memberScoped) {
        const member = memberTarget(session(target!), true, memberId)
        return member ? store.entity(member).name : undefined
      }
      if (memberId) throw new ToolError('只有多人会话的 context、tools 和 toolGroups 查询接受 memberId。')
    },
    targets(scope, query) {
      if (scope === 'global') return []
      const rows = catalogue(scope), found = rows.find(row => row.id === query)
      return (found ? [found] : rows.filter(row => row.name === query)).map(row => ({ id: row.id, label: `${scopeNames[scope]}：${row.name}`, hint: 'hint' in row ? String(row.hint) : undefined }))
    },
    async read({ scope, target, path, mode, memberId }) {
      const [first, ...rest] = path
      let root: unknown
      if (scope === 'catalog') {
        const kinds = ['entity', 'session', 'scene', 'preset', 'modules'] as const
        if (!first) return kinds
        const kind = kinds.find(k => k === first)
        if (!kind) throw new ToolError(`没有名为「${first}」的配置目录。path 的第一项应为 ${kinds.join('、')} 之一。`)
        if (mode === 'list' && kind === 'session' && rest.length === 0) return sessionCatalogue().map(({ id, name, kind }, index) => ({ index, id, name, kind }))
        root = fieldAt(kind === 'modules' ? registry.list() : catalogue(kind), rest)
      } else if (scope === 'session' && first === 'actions') {
        if (!rest.length) return sessionSettingActions
        const action = sessionSettingActions.find(a => a === rest[0]); if (!action) throw new ToolError(`没有名为「${rest[0]}」的会话设置操作。用 mode: "schema"、path: ["actions"] 可列出操作名。`)
        if (rest.length !== 1) throw new ToolError(`要查看「${action}」的参数，请用 mode: "schema"、path: ${JSON.stringify(['actions', action])}。`)
        return schemaOf(z.strictObject(without(commandShape(action), 'type', 'sessionId', 'version', 'memberId')))
      } else if (scope === 'entity' && first === 'visualLink') {
        if (mode === 'schema') return schemaOf(visualDesignShape)
        root = fieldAt(inspectVisualLink(registry.forGlobal(store.configs.global()), store.entity(target!)), rest)
      } else if (mode === 'schema') {
        if (!first) return Object.keys(shapes[scope])
        if (!Object.hasOwn(shapes[scope], first)) throw new ToolError(`${scopeNames[scope]}设置没有名为「${first}」的可编辑顶层字段。${fieldLookupHint(first, Object.keys(shapes[scope]))}`)
        if (rest.length) throw new ToolError(`schema 只接受顶层字段。请用 path: ${JSON.stringify([first])} 查看「${first}」及其子字段的结构。`)
        return schemaOf(scope === 'global' && first === 'statusPanels' ? statusPanelLibraryAuthoringSchema : shapes[scope][first])
      } else if (scope === 'session' && (first === 'roster' || isMemberPath(first))) {
        const s = actionSession(target!, first !== 'roster', memberId)
        const memberIds = s.scene?.memberIds ?? [s.entityId]
        root = fieldAt(first === 'roster'
          ? { entityId: s.entityId, memberIds, members: memberIds.map(id => ({ id, name: store.entity(id).name })), nextSpeakerId: s.scene?.nextSpeakerId, situation: s.scene?.situation }
          : readMemberSettings(s, first), rest)
      } else {
        if (first && !Object.hasOwn(shapes[scope], first)) throw new ToolError(`${scopeNames[scope]}设置没有名为「${first}」的可读顶层字段。${fieldLookupHint(first, Object.keys(shapes[scope]))}`)
        root = fieldAt(snapshot(scope, target ?? '').fields, path)
      }
      if (mode === 'list' && scope === 'session' && first === 'tools' && !rest.length && Array.isArray(root)) return root.map(({ key, name }, index) => ({ index, id: key, key, name }))
      return mode === 'list' ? listing(root) : root === undefined ? { unset: true } : root
    },
    propose({ scope, target = '', edits, replacementModelId }, imageId) {
      const { fields, label, version } = snapshot(scope, target)
      const changed = new Set(edits.map(e => e.path[0]))
      if (replacementModelId && scope !== 'global') throw new ToolError('只有全局模型变更可以指定替代模型。')
      const libraryImage = edits.find(e => e.op === 'image' && e.path.length === 1 && e.path[0] === 'imageLibrary' && scope === 'entity')
      const operations = edits.map(e => e === libraryImage ? { op: 'append' as const, path: e.path, valueJson: JSON.stringify({ id: imageId, name: jsonValue(e.valueJson), uses: ['visual'] }) } : e)
      for (const { path, op } of operations) {
        if (path[0] === 'appearance' && path.length > 1 && !fields.appearance && op !== 'remove') fields.appearance = scope === 'entity' ? { avatar: null, cover: null } : { background: null }
        if (op === 'remove' && path.length === 1 && (path[0] === 'appearance' || scope === 'entity' && ['imageLibrary','replyDisplayMode','pinned'].includes(path[0]))) throw new ToolError('请设置明确的空素材列表、默认展示、取消置顶，或单独清空外观中的图片字段。')
      }
      const { next, lines, ids } = patchSettings(fields, operations, Object.keys(shapes[scope]), imageId)
      if (libraryImage && (!Array.isArray(next.imageLibrary) || !next.imageLibrary.some(item => record(item) && item.id === imageId))) throw new ToolError('请保留预览中的实体素材。')
      if ((scope === 'global' || scope === 'entity') && changed.has('appearance')) {
        const before = record(fields.appearance) ? fields.appearance : {}, after = record(next.appearance) ? next.appearance : {}
        if (scope === 'entity' && (after.cover ?? null) !== (before.cover ?? null)) throw new ToolError('旧版封面不在外观设置中，请保留原值。')
        for (const key of ['avatar', 'background', 'portrait']) {
          const selected = edits.some(e => e.op === 'image' && e.path[1] === key)
          if (selected ? after[key] !== imageId : after[key] != null && after[key] !== before[key]) throw new ToolError('更换图片请使用 image 操作，并保留本机选择的素材以供预览。')
        }
      }
      let command: ChatCommand
      let visualTrial: VisualTrialData | undefined
      let trialRevision: number | undefined
      if (scope === 'global') {
        const c = checked({ type: 'global.save', config: { ...next, revision: version, schemaVersion: 1 } })
        const previous = store.configs.global()
        if (changed.has('statusPanels')) validateStatusPanelDesigns(previous.statusPanels ?? [], c.config.statusPanels ?? [])
        const existing = new Set(previous.connections.map(c => c.id))
        const generated = new Set(ids.values())
        if (c.config.connections.some(c => !existing.has(c.id) && !generated.has(c.id))) throw new ToolError('新连接必须用 $new:别名 生成新 ID，不能接管既有凭据。')
        const { remaining, affected } = modelRemovalImpact(c.config.models, store.sessions())
        if (affected.length) {
          replacementModelId = replacementModelId && (ids.get(replacementModelId) ?? replacementModelId)
          if (!replacementModelId || !remaining.has(replacementModelId)) throw new ToolError('有会话正在使用待删除的模型，请指定有效的替代模型配置。')
          c.modelReassignment = { modelProfileId: replacementModelId, sessionIds: affected.map(s => s.id) }
          lines.push(`以下会话将改用模型 ${replacementModelId}：\n${affected.map(s => `${s.title}（${s.id}）`).join('\n')}`)
        } else if (replacementModelId) throw new ToolError('没有需要更换模型的会话。')
        if (['models','connections','defaultModelProfileId','speechService','imagePresets'].some(k => changed.has(k))) lines.push('模型、服务或代理设置会改变后续请求的目的地、发送的数据或费用。请核对连接、模型与地址。')
        if (changed.has('webProxyUrl')) lines.push('此修改影响所有实体后续运行中的网页搜索和读取。请核对代理地址。')
        if (edits.some(({ path }) => path.length === 5 && path[0] === 'statusPanels' && path[2] === 'styles' && ['html', 'css'].includes(path[4]))) lines.push('外观修改会影响使用这款样式的所有面板。')
        command = c
      } else if (scope === 'entity') {
        const { pinned, ...entity } = next
        if (changed.has('pinned')) {
          if (changed.size !== 1) throw new ToolError('置顶请单独提出修改。')
          return prepared(checked({ type: 'entity.pin', id: target, pinned }), `${label}\n${lines.join('\n')}`, () => {
            if (store.entity(target).revision !== version || store.pinnedEntityIds().includes(target) !== fields.pinned) throw new ToolError('实体或置顶状态已变化，请重新确认。')
          })
        }
        const c = checked({ type: 'entity.save', id: target, revision: version, ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
        const old = store.entity(target)
        if (changed.has('instances') || changed.has('imageLibrary')) {
          const global = store.configs.global()
          visualTrial = prepareVisualLink(registry, global, old, c, lines)
          if (visualTrial) trialRevision = global.revision
        }
        const { removed, affected } = moduleRemovalImpact(old, c.instances, store.sessions())
        if (removed.length) {
          c.confirmedRemovedIds = removed.map(i => i.instanceId)
          c.confirmedSessionIds = affected.map(s => s.id)
          lines.push(`移除模块「${removed.map(i => i.name).join('、')}」会清理关联覆盖、授权及该实例的动态记忆。受影响会话：${affected.map(s => `${s.title}（${s.id}）`).join('、') || '无'}。`)
        }
        if (changed.has('instances')) lines.push('修改实体的默认装配与配置，不授予任何工具执行权限。')
        command = c
      } else if (scope === 'session') {
        command = checked({ type: 'session.settings', sessionId: target, version, settings: next })
        if (changed.has('workspaceDirectory')) lines.push('工作目录变更会调整文件访问范围，不代表已授权执行。')
        if (changed.has('speech') || changed.has('modelProfileId')) lines.push('后续对话或自动朗读可能将内容发送给所选服务。')
      } else if (scope === 'scene') {
        command = checked({ type: 'scene.save', id: target, revision: version, ...next }); lines.push('默认成员用于新会话，公共背景影响此场景下的会话。')
      } else {
        const source = store.configs.presets().presets.find(p => p.id === target)?.importSource
        command = checked({ type: 'preset.save', id: target, revision: version, content: { ...next, ...(source && { importSource: source }) } }); lines.push('只修改预设，不回写已创建的实体。')
      }
      const owner = scope === 'session' ? session(target).entityId : undefined
      return { visualTrial, ...prepared(command, `${label} · 修订 ${version}\n\n${lines.join('\n\n')}`, () => {
        if (trialRevision !== undefined && store.configs.global().revision !== trialRevision) throw new ToolError('全局模型或字段配置可能已变化，请重新预览联动。')
        if (snapshot(scope, target).version !== version || (owner && session(target).entityId !== owner)) throw new ToolError('目标配置已更新，请按当前设置重新预览。')
      }) }
    },
    sessionAction(id, action, fieldsJson, memberId) {
      const memberScoped = !action.startsWith('session.')
      const s = actionSession(id, memberScoped, memberId), fields = jsonValue(fieldsJson)
      if (!sessionSettingActions.includes(action) || !record(fields) || ['type','version','sessionId','memberId'].some(k => Object.hasOwn(fields,k))) throw new ToolError('请选择会话设置操作，只提供该操作的业务字段。')
      const command = checked({ ...fields, type: action, sessionId: id, ...(memberId && { memberId }), ...(action === 'session.rename' ? {} : { version: s.version }) })
      const entity = store.entity(s.entityId), globalVersion = store.configs.global().revision
      const entry = typeof fields.entryId === 'string' ? s.context.entries.find(e => e.id === fields.entryId) : undefined
      const previous = action === 'session.members' || action === 'session.speaker' ? `当前成员：${(s.scene?.memberIds ?? [s.entityId]).map(i => store.configs.readEntity(i).name).join('、')}。`
        : typeof fields.instanceId === 'string' ? `模块：${entity.instances.find(i => i.instanceId === fields.instanceId)?.name ?? fields.instanceId}。`
        : entry && 'name' in entry ? `条目：${entry.name}。` : ''
      const impact = action === 'session.members' ? '调整本场成员可能让新成员看到公共对话，离场成员的授权会撤销。' : action === 'tool.group' ? '改变历史工具材料是否参与后续请求，不改原始记录。' : '此操作不授予工具权限。'
      return prepared(command, `会话「${s.title}」${memberScoped ? ` · 成员「${entity.name}」${memberId ? `（${memberId}）` : ''}` : ''}\n${previous}\n${action}\n${JSON.stringify(fields, null, 2)}\n${impact}`, () => {
        const now = actionSession(id, memberScoped, memberId)
        if (now.version !== s.version || now.title !== s.title || (memberScoped && (now.entityId !== s.entityId || store.entity(entity.id).revision !== entity.revision)) || store.configs.global().revision !== globalVersion) throw new ToolError('会话或设置已变化，请重新确认。')
      })
    },
  }
}
