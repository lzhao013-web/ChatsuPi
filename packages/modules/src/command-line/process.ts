import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { ToolError } from '@chatsupi/core/modules'
import { CommandOutput } from './output'

const windows = process.platform === 'win32'
const system32 = windows ? join(process.env.SystemRoot!, 'System32') : ''
export const shell = windows ? join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh'
export const shellName = windows ? 'Windows PowerShell 5.1 (powershell.exe)' : '/bin/sh'
export const shellSyntax = windows ? 'Use Windows PowerShell 5.1 syntax, not PowerShell 7 operators such as && or ||.'
  : 'Use portable POSIX sh syntax, not Bash extensions such as [[ ... ]] or pipefail.'
const powershellSetup = '[Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false)'
const powershellExit = 'if (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }'

async function stopTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (!pid) return
  if (windows) {
    if (child.exitCode !== null || child.signalCode !== null) return
    return new Promise(resolve => {
      execFile(join(system32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, error => {
        if (error && child.exitCode === null && child.signalCode === null) child.kill()
        resolve()
      })
    })
  }
  // 子进程在独立进程组中执行。即使外层 shell 已退出，仍尝试停止同组的后代。
  try { process.kill(-pid, 'SIGKILL') } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

export async function runCommand(command: string, cwd: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const start = performance.now()
  const args = windows ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${powershellSetup}\n${command}\n${powershellExit}`] : ['-c', command]
  const child = spawn(shell, args, { cwd, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] })
  const stdout = new CommandOutput(), stderr = new CommandOutput()
  child.stdout.on('data', stdout.append)
  child.stderr.on('data', stderr.append)
  const { code, exitSignal } = await new Promise<{ code: number | null; exitSignal: NodeJS.Signals | null }>((resolve, reject) => {
    const stop = () => {
      // 先尝试终止进程树，再关闭管道。脱离进程组的后代不一定可追踪。
      void stopTree(child).finally(() => { child.stdout.destroy(); child.stderr.destroy() }).then(() => reject(signal!.reason), reject)
    }
    signal?.addEventListener('abort', stop, { once: true })
    child.once('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', stop)
      reject(new ToolError(`无法启动命令（${error.code ?? error.name}），请检查工作目录和 ${shellName}。`))
    })
    child.once('close', (code, exitSignal) => {
      signal?.removeEventListener('abort', stop)
      if (!signal?.aborted) resolve({ code, exitSignal })
    })
  })
  return { exitCode: code, signal: exitSignal, durationMs: Math.round(performance.now() - start), stdout: stdout.text(), stderr: stderr.text() }
}
