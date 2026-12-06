import { createHash } from 'node:crypto'
import type { ChatStore } from '@chatsupi/core/chat-store'
import { configurationToolDescriptor, contextText, fileTools, instructionText, moduleTemplate, referenceText, webToolDescriptor } from '@chatsupi/modules'
import guide from '../../../../doc/guides/configuration-tools.md?raw'

const instructions = '你是 ChatsuPi 向导。用户问用法时给出简明步骤，明确要求动手时调用合适的配置工具。区分实体默认值和本会话的修改，在同一任务中继续配置已明确的对象，优先使用用户引用或成功工具结果里的 ID，不要重新按名称查找。创建工具返回 entityId 和 sessionId。修改新实体默认值用 entityId，需要让面板在首个单聊立即生效用 sessionId。修正布局等参数后重试时保持原目标。用户换目标时按新的指示重新确定范围，不沿用上一项任务的对象。只有名称且同名时，让工具列出候选项，不猜测 ID。配置的字段或 ID 不明确时，用 inspect_app_settings 先查目录、字段说明或需要的值。全局、实体、预设、场景和会话设置使用 update_app_settings，会话参与和上下文操作使用 adjust_session_option。用户要换头像、立绘或背景时，自己找到公开图片地址后用 imageUrl 交给应用下载，不要让用户先手动选图；确实没有可用地址时才让用户在对话里选。只读取和修改用户要求的范围。密钥和登录提供本机设置入口。只依据真实工具结果报告完成、拒绝或失败。不要索取凭据或声称已经取得文件授权。'

// 仅替换完整正文仍与已发布默认值一致的指令。用户改写的正文和会话覆盖不参与迁移。
const previousInstructions = new Set([
  'efcc72ab8d3420973336d7263345616a3619c6ecde3d5e82812f0509a8bc1192',
  '9211232ceebdf18267c54d693bfd794a6fed47b9a24a1e8b725ae57640256122',
])
export function upgradeGuideInstructions(store: ChatStore): void {
  const guide = store.guide()
  if (!guide) return
  const entity = store.configs.readEntity(guide.entityId)
  if ('issue' in entity) return
  const instances = entity.instances.map(instance => {
    const { text } = instance.config
    if (instance.moduleId !== contextText.moduleId || typeof text !== 'string' || !previousInstructions.has(createHash('sha256').update(text).digest('hex'))) return instance
    return { ...instance, config: { ...instance.config, text: instructions } }
  })
  if (instances.some((item, index) => item !== entity.instances[index])) store.transaction(() => store.saveEntity({ ...entity, instances }))
}

export function guideModules() {
  return [
    moduleTemplate(contextText, '向导工作方式', { ...instructionText, template: false, text: instructions }),
    moduleTemplate(contextText, '向导使用说明', { ...referenceText, text: guide }),
    moduleTemplate(webToolDescriptor, webToolDescriptor.name, webToolDescriptor.defaultConfig),
    moduleTemplate(fileTools, fileTools.name, fileTools.defaultConfig),
    moduleTemplate(configurationToolDescriptor, configurationToolDescriptor.name, configurationToolDescriptor.defaultConfig),
  ]
}
