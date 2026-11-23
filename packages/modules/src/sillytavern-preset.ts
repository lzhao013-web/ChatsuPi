import { randomUUID } from 'node:crypto'
import type { OutputCarrierDefinition } from '@chatsupi/core/modules'
import { z } from 'zod'
import { presetImportOptionsSchema, type ModuleTemplate, type PresetImportOptions, type PresetImportPreview } from '@chatsupi/core/preset-contracts'
import { templateReferences } from '@chatsupi/core/templates'
import { character } from './character'
import { contextText, instructionText } from './context-text'
import { userPersona } from './user-persona'
import { outputCarrier } from './output-carrier'
import { regexProcessing } from './regex'
import { importPresetRegex } from './regex/import'

const identifier = z.string().min(1)
const promptSchema = z.object({
  identifier, name: z.string().optional(), content: z.string().optional(), enabled: z.boolean().optional(),
  marker: z.boolean().optional(), role: z.string().optional(), injection_position: z.number().int().optional(),
  injection_depth: z.number().int().optional(), injection_order: z.number().int().optional(),
  injection_trigger: z.array(z.string()).optional(), forbid_overrides: z.boolean().optional(),
})
const orderEntry = z.object({ identifier, enabled: z.boolean().optional() })
const sourceSchema = z.object({
  prompts: z.array(promptSchema).min(1),
  prompt_order: z.union([z.array(orderEntry), z.array(z.object({ character_id: z.number().int(), order: z.array(orderEntry) }))]).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
})
type Source = z.infer<typeof sourceSchema>

function readOrder(order: Source['prompt_order']) {
  if (!order?.length) return
  const flat = order.filter((item) => 'identifier' in item)
  if (flat.length) return flat
  const lists = order.filter((item) => 'order' in item)
  // 酒馆聊天补全管理器的全局提示顺序使用这个固定 ID。
  const global = lists.find(({ character_id }) => character_id === 100001)
  if (global) return global.order
  if (lists.length === 1) return lists[0].order
  throw new Error('文件含多套角色提示顺序，但缺少全局顺序，无法确定哪一套应当导入')
}

function template(definition: Pick<typeof contextText, 'moduleId' | 'configVersion' | 'name'>, config: Record<string, unknown>, name = definition.name, enabled = true): ModuleTemplate {
  return { templateId: randomUUID(), moduleId: definition.moduleId, configVersion: definition.configVersion, name, config, enabled }
}

const modelFields = ['temperature', 'top_p', 'top_k', 'openai_max_tokens', 'openai_max_context', 'reasoning_effort', 'tool_reasoning_mode', 'stream_openai', 'function_calling']
const flowFields = ['impersonation_prompt', 'continue_nudge_prompt', 'new_chat_prompt', 'new_group_chat_prompt', 'new_example_chat_prompt', 'group_nudge_prompt', 'assistant_prefill', 'assistant_impersonation']

export function importSillyTavernPreset(filename: string, text: string, inputOptions: PresetImportOptions = { destinations: {} }): PresetImportPreview {
  const options = presetImportOptionsSchema.parse(inputOptions)
  let json: unknown
  try { json = JSON.parse(text) } catch { throw new Error('预设文件不是有效的 JSON') }
  const parsed = sourceSchema.safeParse(json)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.map(String).join('.')
    throw new Error(`不是有效的酒馆聊天补全预设${field ? `（${field}）` : ''}`)
  }
  const { prompts, prompt_order, extensions } = parsed.data
  const byId = new Map(prompts.map((prompt) => [prompt.identifier, prompt]))
  if (byId.size !== prompts.length) throw new Error('预设含重复的提示词标识符，无法确定提示词正文')
  for (const id of Object.keys(options.destinations)) if (!byId.has(id)) throw new Error(`导入用途引用了不存在的提示词：${id}`)
  const order = readOrder(prompt_order)
  const listed = new Set(order?.map(({ identifier }) => identifier))
  if (order && listed.size !== order.length) throw new Error('预设顺序含重复的提示词标识符')
  const entries = order ? [...order, ...prompts.filter(({ identifier }) => !listed.has(identifier)).map(({ identifier }) => ({ identifier, enabled: false }))] : prompts
  const notes: string[] = []
  const rows: PresetImportPreview['review']['rows'] = []
  const modules: ModuleTemplate[] = []
  const carrierConfig: OutputCarrierDefinition = structuredClone(outputCarrier.defaultConfig)
  const dispatch: typeof carrierConfig.messages = []
  const fieldParts = new Map<'description' | 'parameterDescription' | 'contextPrefix' | 'contextSuffix' | 'messagePrefix' | 'messageSuffix', string[]>()
  let useCarrier = false, carrierEnabled = false
  if (!order) notes.push('文件没有提供可用的提示顺序，使用 prompts 数组顺序。')
  const present = (fields: string[]) => fields.filter((field) => Object.hasOwn(json as object, field))
  const model = present(modelFields)
  const flow = present(flowFields)
  if (model.length) notes.push(`模型参数已保存在来源 JSON，未应用：${model.join('、')}。请在模型配置中单独设置。`)
  if (flow.length) notes.push('代写用户、续写引导、新聊天提示和预填等生成流程保存在来源 JSON，尚未应用。')
  if (extensions && Object.hasOwn(extensions, 'tavern_helper')) notes.push('酒馆助手脚本已保存在来源 JSON，不执行 JavaScript。可将提示词手动指定为传输模块的调度消息或说明。')
  const historyIndex = entries.findIndex(({ identifier }) => identifier === 'chatHistory')
  let needsChar = false, needsUser = false, personaSlot = false
  for (const [index, entry] of entries.entries()) {
    const prompt = byId.get(entry.identifier)
    const name = (prompt?.name?.trim() || entry.identifier.trim() || '未命名提示词').slice(0, 120)
    const destination = Object.hasOwn(options.destinations, entry.identifier) ? options.destinations[entry.identifier] : 'context'
    const row = { identifier: entry.identifier, name, destination }
    if (!prompt) {
      rows.push({ ...row, status: 'preserved', detail: '顺序引用了文件中不存在的提示词。原引用保存在来源 JSON。' })
      continue
    }
    const wasEnabled = entry.enabled ?? prompt.enabled ?? true
    if (prompt.identifier === 'personaDescription' && wasEnabled) personaSlot = true
    const content = prompt.content
    if (content === undefined || ((destination === 'context' || destination === 'dispatch') && !content.trim())) {
      rows.push({ ...row, status: 'preserved', detail: prompt.marker ? '空的动态槽位，已保留来源。历史、角色卡、人设和世界书由对应模块提供，不把槽位当成指令。' : '空正文已保留来源，不产生上下文。' })
      continue
    }
    let references: ReturnType<typeof templateReferences> | undefined, macroIssue = ''
    try { references = templateReferences(content) } catch (error) { macroIssue = error instanceof Error ? error.message : '宏语法无效' }
    if (destination !== 'context') {
      useCarrier = true
      const triggered = !!prompt.injection_trigger?.length
      const transferEnabled = wasEnabled && !triggered && !macroIssue
      if (destination === 'dispatch') {
        const role = prompt.role ?? 'system'
        if (role !== 'system' && role !== 'user' && role !== 'assistant') {
          rows.push({ ...row, status: 'preserved', detail: '未知消息角色，保留来源供修正，未加入调度消息。' })
          continue
        }
        dispatch.push({ role, content, enabled: transferEnabled })
      } else if (transferEnabled) {
        const fields = { 'tool-description': 'description', 'parameter-description': 'parameterDescription', 'context-prefix': 'contextPrefix', 'context-suffix': 'contextSuffix', 'message-prefix': 'messagePrefix', 'message-suffix': 'messageSuffix' } as const
        const field = fields[destination]
        fieldParts.set(field, [...(fieldParts.get(field) ?? []), content])
      }
      carrierEnabled ||= transferEnabled
      if (transferEnabled) { needsChar ||= references?.has('char') === true; needsUser ||= references?.has('user') === true }
      rows.push({ ...row, status: transferEnabled ? 'enabled' : 'disabled', detail: `${triggered ? '不支持按生成动作触发，未自动启用。' : ''}${macroIssue ? `宏未启用：${macroIssue}。` : ''}按提示顺序转入传输模块，所选用途替代原注入位置。已支持的宏在请求编译时展开。停用的说明和包装文字仅保存在来源。` })
      continue
    }
    let role = prompt.role ?? 'system'
    const injection = prompt.injection_position ?? 0
    const depth = prompt.injection_depth ?? 4
    const blockers: string[] = [], changes: string[] = []
    if (prompt.injection_trigger?.length) blockers.push('不支持按生成动作触发')
    if (prompt.forbid_overrides) changes.push('酒馆的禁止覆盖标记不生效')
    if (!['system', 'assistant', 'user'].includes(role)) { blockers.push('未知消息角色'); role = 'system' }
    if (injection !== 0 && injection !== 1) blockers.push('未知注入位置')
    if (injection === 1 && depth < 0) blockers.push('历史深度无效')
    if (role === 'system' && injection === 1) blockers.push('不支持在历史中途插入 system')
    if (role !== 'system' && injection === 0 && historyIndex < 0) blockers.push('缺少聊天历史槽位，无法确定前后位置')
    if (macroIssue) blockers.push(`宏未启用：${macroIssue}`)
    const enabled = wasEnabled && !blockers.length
    if (enabled) {
      needsChar ||= references?.has('char') === true
      needsUser ||= references?.has('user') === true
    }
    if (role === 'system') {
      const location = injection === 0 && historyIndex >= 0 && index > historyIndex ? '原在历史之后，改放系统区' : '放入系统区'
      changes.push(location)
      modules.push(template(contextText, { ...instructionText, text: content }, name, enabled))
    } else {
      const position = injection === 1 ? 'depth' : index < historyIndex ? 'start' : 'end'
      changes.push(`${role} · ${position === 'depth' ? `历史深度 ${Math.max(depth, 0)}` : position === 'start' ? '历史之前' : '历史之后'}`)
      if (injection === 1 && prompt.injection_order !== undefined && prompt.injection_order !== 100) changes.push('注入优先级未导入，同位置按模块顺序排列')
      modules.push(template(contextText, { ...instructionText, text: content, role, position, depth: Math.max(depth, 0) }, name, enabled))
    }
    const detail = [...(!wasEnabled ? [order && !listed.has(entry.identifier) ? '不在所选顺序中' : '原预设已停用'] : []), ...blockers, ...changes].join('；')
    rows.push({ ...row, status: enabled ? 'enabled' : 'disabled', detail: `${detail}。` })
  }
  const regex = importPresetRegex(json)
  notes.push(...regex.notes)
  if (regex.rules.length) modules.push(template(regexProcessing, { rules: regex.rules }))
  if (useCarrier) {
    if (dispatch.length) carrierConfig.messages = dispatch
    for (const [field, parts] of fieldParts) carrierConfig[field] = parts.join('\n\n')
    modules.push(template(outputCarrier, { ...carrierConfig }, outputCarrier.name, carrierEnabled))
    notes.push('已装配工具正文传输。调度消息保留角色、顺序与启停，不自动补用户消息或模拟执行。未指定的字段使用模块默认值。可在模块装配修改正文、排序和上下文包装。')
  }
  if (needsUser || personaSlot) {
    modules.unshift(template(userPersona, { ...userPersona.defaultConfig }))
    notes.push(needsUser ? '已装配用户人设。创建会话时请选择有称呼的人设，用于展开 {{user}}。' : '已装配用户人设。新会话可从现有人设库选择资料。')
  }
  if (needsChar) {
    modules.unshift(template(character, { ...character.defaultConfig, name: '角色' }))
    notes.push('已为 {{char}} 装配角色设定，名称暂用「角色」。可在模块装配修改，文件未包含角色卡正文。')
  }
  if (modules.some((module) => module.enabled && module.moduleId === contextText.moduleId && module.config.role !== 'system')) notes.push('历史内指令保留 user 或 assistant 角色，发送时使用 ChatsuPi 的注入标记。')
  const name = (filename.replace(/\.json$/iu, '').trim() || '导入的酒馆预设').slice(0, 120)
  return { content: { name, description: '从 SillyTavern 聊天补全预设导入。', modules, importSource: { filename, text, options } }, review: { notes, rows } }
}
