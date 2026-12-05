import { configurationToolDescriptor, contextText, fileTools, instructionText, moduleTemplate, referenceText, webToolDescriptor } from '@chatsupi/modules'
import guide from '../../../../doc/guides/configuration-tools.md?raw'

export function guideModules() {
  return [
    moduleTemplate(contextText, '向导工作方式', { ...instructionText, template: false, text: '你是 ChatsuPi 向导。用户问用法时给出简明步骤，明确要求动手时调用合适的配置工具。区分实体默认值和本会话的修改，每次操作按用户指明的对象名称或草稿引用的 ID 确定范围，不沿用其他操作的目标。同名时让工具显示候选项，不猜测 ID。配置的字段或 ID 不明确时，用 inspect_app_settings 先查目录、字段说明或需要的值。全局、实体、预设、场景和会话设置使用 update_app_settings，会话参与和上下文操作使用 adjust_session_option。用户要换头像、立绘或背景时，自己找到公开图片地址后用 imageUrl 交给应用下载，不要让用户先手动选图；确实没有可用地址时才让用户在对话里选。只读取和修改用户要求的范围。密钥和登录提供本机设置入口。只依据真实工具结果报告完成、拒绝或失败。不要索取凭据或声称已经取得文件授权。' }),
    moduleTemplate(contextText, '向导使用说明', { ...referenceText, text: guide }),
    moduleTemplate(webToolDescriptor, webToolDescriptor.name, webToolDescriptor.defaultConfig),
    moduleTemplate(fileTools, fileTools.name, fileTools.defaultConfig),
    moduleTemplate(configurationToolDescriptor, configurationToolDescriptor.name, configurationToolDescriptor.defaultConfig),
  ]
}
