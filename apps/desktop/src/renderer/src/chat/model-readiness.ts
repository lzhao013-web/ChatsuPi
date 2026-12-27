import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalConfiguration, GlobalConnection, GlobalModelProfile } from '@chatsupi/core/configuration'
import type { GlobalPreset } from '@chatsupi/core/preset-contracts'

/** 删除后没有替代模型时，不能留下一条仍需模型的引用。默认值与快捷项可以随删除清空。 */
export function emptyModelsIssue(state: Pick<ChatState, 'sessions' | 'scenes'>, config: Pick<GlobalConfiguration, 'imagePresets'>) {
  const scene = state.scenes.find(({ options }) => options?.modelProfileId || Object.values(options?.members ?? {}).some(member => member.modelProfileId))
  if (scene) return `请先更换或取消场景「${scene.name}」或其成员的模型。`
  const preset = config.imagePresets?.find(item => item.draftModelProfileId)
  if (preset) return `请先将绘图预设「${preset.name}」的画面描述模型改为跟随会话，或添加替代模型。`
  if (state.sessions.some(session => session.modelProfileId)) return '仍有会话使用这些模型，请先添加替代模型。'
}

export function needsCredential(connection: GlobalConnection) {
  return connection.authMode !== 'none' && connection.vertex?.mode !== 'adc'
}

export function usesConnectionKey(connection: GlobalConnection) {
  return connection.kind !== 'chatgpt-subscription' && needsCredential(connection)
}

export async function saveConnectionKey(save: (command: ChatCommand) => Promise<void>, connection: GlobalConnection, key: string) {
  try { await save({ type: 'connection.key', connectionId: connection.id, key: key.trim() }) }
  catch (cause) { throw new Error(`全局设置已保存，但“${connection.name}”的凭据未保存：${cause instanceof Error ? cause.message : '保存凭据失败'}`) }
}

export function firstChatCommand(assistant: GlobalPreset, modelProfileId: string, userPersonaId: string | null): ChatCommand {
  return { type: 'entity.start', preset: { id: assistant.id, revision: assistant.revision }, name: assistant.name, modelProfileId, userPersonaId }
}

/** 只判断配置和凭据是否齐全，不探测网络，也不代替模型权限校验。 */
export function configuredModels(global: GlobalConfiguration, credentials: Record<string, boolean>) {
  const ready = new Set(global.connections.filter(c => !needsCredential(c) || credentials[c.id]).map(c => c.id))
  return global.models.filter(model => model.modelId.trim() && ready.has(model.connectionId))
}

export function onboardingStatus(global: GlobalConfiguration, credentials: Record<string, boolean>) {
  const models = configuredModels(global, credentials)
  const selected = models.find(m => m.id === global.defaultModelProfileId)
  if (selected) return { title: '默认模型', detail: selected.name, selected }
  if (models.length) return { title: '请选择默认模型', detail: `已有 ${models.length} 个模型配置完整，选择一个用于新会话。` }
  if (global.models.length) return { title: '模型缺少凭据', detail: '请为连接保存 API Key 或完成登录。' }
  if (global.connections.length) return { title: '还需要添加聊天模型', detail: '打开连接，获取模型列表或手动填写模型 ID。' }
  return { title: '连接你的第一个模型', detail: '使用 ChatGPT 订阅、API Key，或连接本地模型。' }
}

export function modelLabel(global: GlobalConfiguration, model: GlobalModelProfile) {
  return `${model.name} · ${global.connections.find(c => c.id === model.connectionId)?.name ?? ''}`
}
