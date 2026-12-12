import { z } from 'zod'
import { ToolError, type ModuleDefinition } from '@chatsupi/core/modules'
import { runCommand, shell, shellName, shellSyntax } from './process'

const args = z.strictObject({ command: z.string().min(1).describe(`Complete command. ${shellSyntax} Each call starts a fresh non-interactive shell.`) })
const config = z.strictObject({})
export const commandLine: ModuleDefinition<z.infer<typeof config>> = {
  moduleId: 'command-line', name: '命令行', version: '1.0.0', configVersion: 1, repeatable: false,
  configSchema: config, defaultConfig: {}, usesWorkspaceDirectory: true,
  editor: { category: 'tools', description: '让助手运行本机命令，例如检查类型、运行测试或查看 Git 差异。', fields: [], variables: [],
    hints: ['每条命令从会话工作目录启动。可逐条批准，也可只在本轮回复内放行。'] },
  contributeTools: (_config, { workspaceDirectory: cwd }) => {
    const issue = '请在会话设置中选择工作目录'
    return [{ toolId: 'run', scopeIdentity: cwd, ...(!cwd ? { issue, issueAction: 'session-settings' as const } : {}),

      scope: async raw => {
        if (!cwd) throw new ToolError(issue)
        const { command } = args.parse(raw)
        if (!command.trim() || command.includes('\0')) throw new ToolError('命令不能只有空白或含有空字符')
        return `Shell：${shell}\n工作目录：${cwd}`
      },
      tool: { approvalPolicy: () => ({
        rules: [{ range: 'all', durations: ['run'], identity: [], scope: '运行任意本机命令', label: '允许本轮命令' }],
        notice: '命令以当前系统用户权限运行，可读写工作目录外的文件或联网。输出会发给当前模型。允许本轮后，任意后续命令都不再询问，直到本次回复结束或停止。',
      }), name: 'run_command', label: '运行命令', description: `Run a foreground command using ${shellName} from the session workspace. No interactive input, persistent shell or background jobs. Returns exit code, elapsed time, stdout and stderr; long output keeps the head and tail.`, parameters: z.toJSONSchema(args),
        execute: async (_id, raw, signal) => {
          const { command } = args.parse(raw)
          const result = await runCommand(command, cwd!, signal)
          const status = result.exitCode === null ? `终止信号 ${result.signal}` : `退出码 ${result.exitCode}`
          const summary = `${status} · ${result.durationMs} ms`
          return { content: [{ type: 'text', text: `${summary}\n\n标准输出：\n${result.stdout || '（无）'}\n\n标准错误：\n${result.stderr || '（无）'}` }],
            details: { summary, exitCode: result.exitCode, signal: result.signal, durationMs: result.durationMs }, isError: result.exitCode !== 0 }
        },
      },
    }]
  },
}
