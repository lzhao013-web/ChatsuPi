import { z } from 'zod'
import { LocalPreviewError, type ModuleDefinition, type ToolContribution, type ToolPolicy } from '@chatsupi/core/modules'
import { FileAccess, FileAccessError } from './access'
import { listArgs, listDirectory, readArgs, readFileRange } from './read'
import { searchArgs, searchFiles } from './search'
import { writeTools } from './write'

const configSchema = z.object({ read: z.boolean(), list: z.boolean(), search: z.boolean(), create: z.boolean().optional(), edit: z.boolean().optional() }).strict()
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: undefined })

export const fileTools: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'file-tools', name: '文件工具', version: '3.1.0', configVersion: 2, repeatable: false,
  configSchema, defaultConfig: { read: true, list: true, search: true, create: false, edit: false },
  editor: { description: '查阅会话工作目录内的资料，也可按需开启文本文件的新建和修改。', category: 'tools', variables: [],
    hints: ['工作目录在会话设置中选择。这里仅配置实体提供的文件工具能力。', '读取结果会发送给所选模型。默认需要逐次批准新建和修改。链接和受保护内容不可访问。'],
    fields: [{ key: 'read', label: '读取文本', kind: 'boolean' }, { key: 'list', label: '列出目录', kind: 'boolean' }, { key: 'search', label: '字面量搜索', kind: 'boolean' },
      { key: 'create', label: '新建文本文件', kind: 'boolean' }, { key: 'edit', label: '修改文本文件', kind: 'boolean' }] },
  usesWorkspaceDirectory: true,
  contributeTools: (config, session) => {
    const access = new FileAccess(session.workspaceDirectory ?? '')
    const scope = async () => `工作目录 ${await access.root()}，结果会发送给当前模型。排除链接及已知敏感名称，不是操作系统沙箱。`
    const pathPolicy = (specific: string, broad: string) => async (args: unknown): Promise<ToolPolicy> => {
      const { path } = z.object({ path: z.string().default('.') }).parse(args)
      const root = await access.root()
      const target = await access.path(path).catch(error => {
        throw new LocalPreviewError(error instanceof FileAccessError ? error.message : '请核对路径是否存在、是否可访问。')
      })
      return { rules: [
        { range: 'resource', durations: ['run', 'session'], identity: [target], action: specific, scope: `${specific} · ${target}` },
        { range: 'all', durations: ['run', 'session'], identity: [root], action: broad, scope: `${broad} · ${root}` },
      ], notice: '按路径授权可重复访问该路径，包括后续变更。工作目录授权覆盖所有子目录。不同文件操作分别批准。' }
    }
    const tools: ToolContribution[] = []
    if (config.read) tools.push({ toolId: 'read', executionMode: 'parallel', scope, tool: {
      approvalPolicy: pathPolicy('读取此文件', '读取整个工作目录内的文本文件'),
      name: 'read_file', label: '读取文本文件', description: 'Read a UTF-8 text range inside the authorized directory. Copy next offset/column to continue, including long lines. No binary, links or protected files.',
      parameters: z.toJSONSchema(readArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await readFileRange(access, readArgs.parse(input), signal)),
    } })
    if (config.list) tools.push({ toolId: 'list', executionMode: 'parallel', scope, tool: {
      approvalPolicy: pathPolicy('列出此目录', '列出工作目录及子目录'),
      name: 'list_directory', label: '列出目录', description: 'List authorized directory entries. Copy nextOffset to continue. Excludes links and protected names.',
      parameters: z.toJSONSchema(listArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await listDirectory(access, listArgs.parse(input), signal)),
    } })
    if (config.search) tools.push({ toolId: 'search', executionMode: 'parallel', scope, tool: {
      approvalPolicy: pathPolicy('在此路径下搜索任意文本', '在整个工作目录搜索任意文本'),
      name: 'search_files', label: '搜索目录内文本', description: 'Search literal text in a file or directory, optionally scoped by glob. Returns matching lines, columns and excerpts. Excludes links and protected names. No matches only describes the searched files. Copy nextOffset to continue; read_file retrieves full source.',
      parameters: z.toJSONSchema(searchArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await searchFiles(access, searchArgs.parse(input), signal)),
    } })
    tools.push(...writeTools(access, config))
    return tools.map((tool) => ({ ...tool, scopeIdentity: session.workspaceDirectory, ...(!session.workspaceDirectory ? { issue: '请在会话设置中选择工作目录', issueAction: 'session-settings' as const } : {}) }))
  },
}
