import type { ComponentType } from 'react'
import type { ModuleInstance, VariableBinding, VariableName } from '@chatsupi/core/chat-contracts'
import { TemplatePreview } from './TemplatePreview'

interface FormProps { config: Record<string, unknown>; change: (config: Record<string, unknown>) => void; bindings: VariableBinding[]; enabled: boolean }
function TextField({ label, field, config, change, bindings, enabled, template = true }: FormProps & { label: string; field: string; template?: boolean }) {
  const text = String(config[field])
  return <div className="mt-3"><label>{label}<textarea value={text} onChange={(event) => change({ ...config, [field]: event.target.value })} /></label>
    {template && <TemplatePreview text={text} enabled={true} participates={enabled} bindings={bindings} />}</div>
}
function CharacterForm(props: FormProps) {
  return <>
    <label className="mt-3">角色名称<input maxLength={120} value={String(props.config.name)} onChange={(event) => props.change({ ...props.config, name: event.target.value })} /></label>
    <TextField {...props} label="身份与人设" field="description" /><TextField {...props} label="性格" field="personality" /><TextField {...props} label="角色背景" field="background" />
    <TextField {...props} label="开场白（可留空）" field="opening" />
    <p className="hint">开场白仅在新建会话时写入，不请求模型。留空则不插入，改名或改写模板不会修改已有开场白。</p>
  </>
}
function UserPersonaForm(props: FormProps) {
  return <>
    <label className="mt-3">用户称呼<input maxLength={120} value={String(props.config.name)} onChange={(event) => props.change({ ...props.config, name: event.target.value })} /></label>
    <TextField {...props} label="用户身份与背景" field="description" /><TextField {...props} label="关系说明" field="relationship" />
  </>
}
function FileToolsForm(props: FormProps) {
  return <><label className="mt-3">授权工作目录<input placeholder="例如 F:\\Projects\\demo，不允许整个磁盘" value={String(props.config.directory)} onChange={(event) => props.change({ ...props.config, directory: event.target.value })} /></label>
    <p className="hint">只读 UTF-8 文本，工具调用前仍需批准。忽略链接、.env、密钥文件及 .git 等受保护内容。输出将发送给所选模型。</p>
    {(['read', 'list', 'search'] as const).map((field, i) => <label className="check-label mt-2" key={field}><input type="checkbox" checked={props.config[field] === true} onChange={(event) => props.change({ ...props.config, [field]: event.target.checked })} />{['读取文本', '列出目录', '字面量搜索'][i]}</label>)}</>
}
function WebToolsForm(props: FormProps) {
  return <><label className="mt-3">搜索后端<select value={String(props.config.provider)} onChange={(event) => props.change({ ...props.config, provider: event.target.value })}><option value="tavily">Tavily</option><option value="exa">Exa</option></select></label>
    <p className="hint">Key 在顶部“搜索服务”中配置。单次搜索只请求当前后端，不自动切换。只读取公开静态网页，不支持登录、脚本或内网。</p>
    {(['search', 'fetch'] as const).map((field, i) => <label className="check-label mt-2" key={field}><input type="checkbox" checked={props.config[field] === true} onChange={(event) => props.change({ ...props.config, [field]: event.target.checked })} />{['网页搜索', '网页读取'][i]}</label>)}</>
}
export const moduleForms: Record<string, { create: () => Record<string, unknown>; Form: ComponentType<FormProps>; variable?: VariableName }> = {
  'file-tools': { create: () => ({ directory: '', read: true, list: true, search: true }), Form: FileToolsForm },
  'web-tools': { create: () => ({ provider: 'tavily', search: true, fetch: true }), Form: WebToolsForm },
  instructions: { create: () => ({ text: '' }), Form: (props) => <TextField {...props} label="指令正文" field="text" /> },
  'text-reference': { create: () => ({ text: '' }), Form: (props) => <TextField {...props} label="资料正文" field="text" template={false} /> },
  character: { create: () => ({ name: '林', description: '', personality: '', background: '', opening: '' }), Form: CharacterForm, variable: 'char' },
  'user-persona': { create: () => ({ name: '阿遥', description: '', relationship: '' }), Form: UserPersonaForm, variable: 'user' },
}

export function entityBindings(instances: ModuleInstance[]): VariableBinding[] {
  return instances.flatMap((instance) => {
    const name = moduleForms[instance.moduleId]?.variable
    return name ? [{ name, instanceId: instance.instanceId, moduleId: instance.moduleId, label: instance.name,
      defaultValue: String(instance.config.name), value: String(instance.config.name), overridden: false, active: instance.enabled }] : []
  })
}
