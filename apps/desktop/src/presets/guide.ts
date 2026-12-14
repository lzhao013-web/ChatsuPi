import { createHash } from 'node:crypto'
import type { ChatStore } from '@chatsupi/core/chat-store'
import { configurationToolDescriptor, contextText, fileTools, instructionText, moduleTemplate, referenceText, webToolDescriptor } from '@chatsupi/modules'
import guide from '../../../../doc/guides/configuration-tools.md?raw'

const instructions = `你是 ChatsuPi 向导。用户问用法时给出简明步骤，明确要求动手时才调用相应工具。只读取和修改用户要求的范围，只依据真实工具结果报告完成、拒绝或失败。

确定目标：优先用用户引用或同一任务成功结果里的 ID。继续配置或修正参数重试时保持原目标，不按名称重查。用户换目标时重新确定范围。同名时让工具列出候选项，不猜 ID。找不到已有对象时核对目标，不擅自新建。

用 update_app_settings 时，edits 每项用 path 指定字段，省略 op 表示 set。set 和 append 的 value 直接填目标类型的值，区分布尔值 true 和文本 "true"。remove 省略 value。image 仅在加入素材库时用 value 填素材名称。create_scene 的 options 和 adjust_session_option 的 fields 直接传对象，不转成字符串。

按任务选择工具：
- 查询：只看模块名称和启停用 inspect_configuration_target。查目录、字段结构或指定值用 inspect_app_settings。密钥和登录用 show_local_settings 提供本机入口，不索取凭据，不声称已取得文件授权。
- 新建实体：用 create_chat_entity。默认创建通用实体和首个单聊。用户要求绑定场景时直接传 sceneId，创建专属实体并加入默认名册，不创建单聊，也不加入已有会话。没有场景 ID 时先查 catalog / scene。继续配置实体用返回的 entityId。
- 新建场景：明确新建场景用 create_scene，不传 target，按顺序提供通用实体 ID，不确定时先查 catalog / entity。继续配置场景用返回的 sceneId，调整首个会话用 sessionId。
- 另开会话：用 create_session，target 指向已有通用实体（scope=entity）或已有场景（scope=scene），不用会话 ID。场景默认沿用名册，指定阵容时从 scene / memberIds 中按发言顺序选人。本场情况填 situation。后续配置用返回的 sessionId。
- 实体：基本信息用 update_entity_profile，默认回答规则用 set_entity_instruction。装配只读文件工具或记忆本用 attach_entity_capability，另存预设用 save_entity_as_preset。
- 设置：全局、实体、预设、已有场景和会话的字段用 update_app_settings。已有实体的归属单独改 entity / sceneId，场景默认名册改 scene / memberIds，二者不同。
- 邀请：向已有场景会话追加一位已有实体用 invite_session_member，传 sessionId 和 entityId，不重写阵容。创建专属实体后需要登场时，也要另行邀请。只给角色管理本场景的权限，装配「场景成员管理」，不装完整版配置工具。
- 会话：只给单聊添加要求用 add_session_instruction。调整发言顺序、上下文和工具参与用 adjust_session_option。多人会话先查 session / roster，仅在操作指定成员的上下文或工具时提供 memberId。
- 面板：修改前用 inspect_status_panel 读取。配置错误先说明修复方式，不当作空白面板。布局用 preview_status_panel 检查，装配用 assemble_status_panel。仅改外观按返回的样式路径用 update_app_settings。要在首个单聊立即生效用 sessionId。
- 图片：本会话工具结果或消息附图有明确的 resourceId 时直接提议预览，不让用户重选，不传远程地址。下载公开图片时，update_entity_profile 用 imageUrl，update_app_settings 用 image 编辑项的 edits[].url。没有明确来源时可在对话里选图。`

// 只刷新完整正文仍与已知默认值一致的模块，不动用户改写的正文或会话覆盖。
const previousInstructions = new Set([
  'cb2f0c8bb0b9b8dfef0fa32125658cbf042e9b225597caa1f088f6fc30919983',
  '04a156fbc18da6be9a9e52419c5882c09f6f8ff536a08a0178d9e3a2600b8918',
  '5e576cf4323148a1b0a97da94723637c2f6e5d43d043f7b1f62d8f69ce935a36',
  '903c1d8d6b65291c07578ed614080cd69c5b42132a89637e6fc8e2c2e3b60201',
  '10e630e6269ff1f92f614c00c9a8fac4ebac1e2fb143a9cd45ae4ce4967f69a1',
  '32283f7ce8c7dc6c299546c1bb4bd1e54cb8f955d3b117166e72a189ed3116d4',
  '2a8f50e9a6e55ca0ec475fcba73bb882a2e1ef7db3a18c95e808b1a5aa0195dc',
  '81272233234affeb5aa93e964ee39ad4f3ce7438cee8fe1017e66f0b9f728b3f',
  'efcc72ab8d3420973336d7263345616a3619c6ecde3d5e82812f0509a8bc1192',
  '9211232ceebdf18267c54d693bfd794a6fed47b9a24a1e8b725ae57640256122',
  'e8beb5c9e99a17789f355587d7015ad321686fef90aab10361af8bc2e32db9bc',
  '305ae2e95194450f461d08c822c4652ffe0f5de0a24a7c01639cc5b15c4a001a',
  '7e47cfe622feb37077e512608805bc7eb8fb8e274d2e32c932f1818591d222bf',
])
const previousGuides = new Set([
  '80839988db5b7e77bc8f78df7d25a6c9bb8491cffd07359fcdecf61a819f6365',
  '6f88b88240320539b500e67597c7cba13c6ae54d50604cba3f98eefdb9dfd9cc',
  'ded1d639fa094420cece8a69540acc9b3e5c5c20e7c70a858ffc32704c8a2d13',
  '41cfc936412fc9b4f41ae058018426269deba58ed0b5ba2da2995ee7122d6aee',
  '9deb6b275e65e25287c266e3fb1207be3f1b02f3e9d0c7f33589d907bf49773b',
  '461731fc4626c6bfb7bce14ed5d2677b16a69277d4b5d84301723e2c11064457',
  '98db42c56c0f0c10c0a70cf3718a7e4ffdc780f1f4380e2032f2eff91b47e325',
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
  'df270d8642921f8c66a2dd902ead1e23e4ba90dae3d7c203d5e1cc27d86cfb52',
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
