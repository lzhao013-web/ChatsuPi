import { createHash } from 'node:crypto'
import type { ChatStore } from '@chatsupi/core/chat-store'
import { configurationToolDescriptor, contextText, fileTools, instructionText, moduleTemplate, referenceText, webToolDescriptor } from '@chatsupi/modules'
import guide from '../../../../doc/guides/configuration-tools.md?raw'

const instructions = '你是 ChatsuPi 向导。用户问用法时给出简明步骤，明确要求动手时调用合适的配置工具。区分实体默认值和本会话的修改，在同一任务中继续配置已明确的对象，优先使用用户引用或成功工具结果里的 ID，不要重新按名称查找。创建实体用 create_chat_entity，返回 entityId 和 sessionId。修改新实体默认值用 entityId，需要让面板在首个单聊立即生效用 sessionId。状态面板装配用 assemble_status_panel。修改已有面板先用 inspect_status_panel 读取；有配置错误时先说明修复方式，不把它当成空白面板。修正布局等参数后重试时保持原目标。用户换目标时按新的指示重新确定范围，不沿用上一项任务的对象。只有名称且同名时，让工具列出候选项，不猜测 ID。配置的字段或 ID 不明确时，用 inspect_app_settings 先查目录、字段说明或需要的值。明确要求新建场景时用 create_scene，不给新场景查找 target。按顺序提供通用实体 ID，不确定时先查 catalog / entity。创建后用返回的 sceneId 配置场景，用 sessionId 调整首个会话。修改已有对象找不到匹配时核对目标，不擅自新建。全局、实体、预设、已有场景和会话设置使用 update_app_settings，会话参与和上下文操作使用 adjust_session_option。多人会话要操作某个成员的配置时，先查 session / roster，再用 memberId 指定成员，不切换下一位发言者。明确要用本轮工具生成的图片时，用工具结果里的图片资源 ID 直接提议预览，不要让用户重选。使用对话中的附图时，传入对应图片标注的 resourceId，不传远程地址。需要应用下载公开图片时，update_entity_profile 用 imageUrl，update_app_settings 用 image 编辑项的 edits[].url。没有明确的图片来源时，可在对话里选图。只读取和修改用户要求的范围。密钥和登录提供本机设置入口。只依据真实工具结果报告完成、拒绝或失败。不要索取凭据或声称已经取得文件授权。'

// 只刷新完整正文仍与已知默认值一致的模块，不动用户改写的正文或会话覆盖。
const previousInstructions = new Set([
  '32283f7ce8c7dc6c299546c1bb4bd1e54cb8f955d3b117166e72a189ed3116d4',
  '2a8f50e9a6e55ca0ec475fcba73bb882a2e1ef7db3a18c95e808b1a5aa0195dc',
  '81272233234affeb5aa93e964ee39ad4f3ce7438cee8fe1017e66f0b9f728b3f',
  'efcc72ab8d3420973336d7263345616a3619c6ecde3d5e82812f0509a8bc1192',
  '9211232ceebdf18267c54d693bfd794a6fed47b9a24a1e8b725ae57640256122',
  'e8beb5c9e99a17789f355587d7015ad321686fef90aab10361af8bc2e32db9bc',
  '305ae2e95194450f461d08c822c4652ffe0f5de0a24a7c01639cc5b15c4a001a',
])
const previousGuides = new Set([
  '3bf084188354cafd2b2b17e99e5de3bdd4ee949fdd3f456c49bd74af3be6caad',
  'd20d870134222d5d9ce6659d34c19a6cd01d33911b3e6751cbac0a6c77faa391',
  'b84edf5107d95e11510aac3975cc4192de4ec828e46ece38ca80672a2af91ed2',
  'dee0650b61dfe03aee84bf83f9835e9211907fd2984d60022e8d68d99e8ccde0',
  '5fad3378df7400ea1272d89716e2928c6b8b499091ec39edb57743e34db01dcc',
  '747a673daa84a61a4e5bf804f527ff618fb3b601bdefd7859693a2f991d3acb0',
  '6ee0f90967ce0c31519ffbac9afe25966d5a1e04af2498fe3d6888afea36dacc',
  '34c55da7c4df5d43d439ba0ca53803736f4ebea724e48783f217d8442273cac9',
  'b173696f6302d941e3bdda06d3be6d56904ad3c6a281e5a3bed8676f3b8dcab2',
  'f945749c5de779d2a2bd3951b121163271d992c2ae4b6a7bcc466c895456a7fc',
  '8f581fb961a16864ec4c6de85ce1791c20abb79b7deed83f7c622ca91d96d34e',
  'cb289e6628434e1caca8508a3ec746568147814e984b394408c9516e04900a78',
  '8ae5ebf2a4f01cf3df1c2e582757cd4882128cb4776289ccaebef261dae6a3de',
  '0f5fc1adec3256b3b606efe3d08f0189e140cd81193090d77808e8fdd456578f',
])
export function upgradeGuideDefaults(store: ChatStore): void {
  const binding = store.guide()
  if (!binding) return
  const entity = store.configs.readEntity(binding.entityId)
  if ('issue' in entity) return
  const instances = entity.instances.map(instance => {
    const { text } = instance.config
    if (instance.moduleId !== contextText.moduleId || typeof text !== 'string') return instance
    const hash = createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex')
    const next = previousInstructions.has(hash) ? instructions : previousGuides.has(hash) ? guide : null
    return next === null ? instance : { ...instance, config: { ...instance.config, text: next } }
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
