import { z } from 'zod'
import type { ModuleDefinition, ToolContribution } from '@chatsupi/core/modules'
import { FileAccess } from './access'
import { listArgs, listDirectory, readArgs, readFileRange } from './read'
import { searchArgs, searchFiles } from './search'
export { FileAccess, FileAccessError } from './access'
export { listDirectory, readFileRange } from './read'
export { searchFiles } from './search'

const configSchema = z.object({ read: z.boolean(), list: z.boolean(), search: z.boolean() }).strict()
const output = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: undefined })

export const fileTools: ModuleDefinition<z.infer<typeof configSchema>> = {
  moduleId: 'file-tools', name: '文件工具', version: '3.0.0', configVersion: 2, repeatable: false,
  configSchema, defaultConfig: { read: true, list: true, search: true },
  editor: { description: '读取、列出和搜索会话工作目录内的文本。', category: 'tools', variables: [],
    hints: ['工作目录在会话设置中选择。这里仅配置实体提供的文件工具能力。', '调用前仍需批准，忽略链接及受保护内容，结果将发送给所选模型。'],
    fields: [{ key: 'read', label: '读取文本', kind: 'boolean' }, { key: 'list', label: '列出目录', kind: 'boolean' }, { key: 'search', label: '字面量搜索', kind: 'boolean' }] },
  contributeContext: () => [],
  contributeTools: (config, session) => {
    const access = new FileAccess(session.workspaceDirectory ?? '')
    const scope = async (args: unknown) => {
      const path = z.object({ path: z.string().optional() }).parse(args).path ?? '.'
      await access.path(path)
      return `只读目录 ${await access.root()}，结果会发送给当前模型。排除链接及已知敏感名称，不是操作系统沙箱。`
    }
    const tools: ToolContribution[] = []
    if (config.read) tools.push({ toolId: 'read', scope, tool: {
      name: 'read_file', label: '读取文本文件', description: 'Read a UTF-8 text range inside the authorized directory. Copy next offset/column to continue, including long lines. No binary, links or protected files.',
      parameters: z.toJSONSchema(readArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await readFileRange(access, readArgs.parse(input), signal)),
    } })
    if (config.list) tools.push({ toolId: 'list', scope, tool: {
      name: 'list_directory', label: '列出目录', description: 'List authorized directory entries. Copy nextOffset to continue. Excludes links and protected names.',
      parameters: z.toJSONSchema(listArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await listDirectory(access, listArgs.parse(input), signal)),
    } })
    if (config.search) tools.push({ toolId: 'search', scope, tool: {
      name: 'search_files', label: '搜索目录内文本', description: 'Search literal text in a file or directory, optionally scoped by glob. Returns matching lines, columns and excerpts. Copy nextOffset to continue; read_file retrieves full source.',
      parameters: z.toJSONSchema(searchArgs, { io: 'input' }),
      execute: async (_id, input, signal) => output(await searchFiles(access, searchArgs.parse(input), signal)),
    } })
    return tools.map((tool) => ({ ...tool, scopeIdentity: session.workspaceDirectory, ...(!session.workspaceDirectory ? { issue: '请在会话设置中选择工作目录' } : {}) }))
  },
}
