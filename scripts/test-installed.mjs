import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (process.platform !== 'win32') throw new Error('此脚本仅验收 Windows NSIS 安装包。其他平台需执行对应安装验收。')
const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
  $ErrorActionPreference = 'Stop'
  foreach ($hive in 'HKCU:', 'HKLM:') {
    $path = $hive + '\Software\Microsoft\Windows\CurrentVersion\Uninstall'
    if (Test-Path -LiteralPath $path) {
      Get-ChildItem -LiteralPath $path | Where-Object { $_.GetValue('DisplayName') -eq 'ChatsuPi' } | Select-Object -ExpandProperty PSChildName
    }
  }`], { encoding: 'utf8', windowsHide: true })
if (check.status !== 0) throw new Error(`无法检查既有安装，停止安装测试：${check.error?.message ?? check.stderr.trim()}`)
if (check.stdout.trim()) throw new Error('检测到已有 ChatsuPi 安装，为避免覆盖，停止安装测试')
const { version } = JSON.parse(await readFile('apps/desktop/package.json', 'utf8'))
const installer = resolve(`release/ChatsuPi-${version}-x64-setup.exe`)
if (!existsSync(installer)) throw new Error('请先运行 bun run package')
const directory = await mkdtemp(join(tmpdir(), 'chatsupi-install-'))
const uninstaller = join(directory, 'Uninstall ChatsuPi.exe')
let failure
try {
  const install = spawnSync(installer, ['/S', `/D=${directory}`], { timeout: 120_000, windowsHide: true })
  if (install.status !== 0) throw new Error(`安装失败：${install.status}`)
  const executable = join(directory, 'ChatsuPi.exe')
  if (!existsSync(executable)) throw new Error('安装后未找到可执行文件')
  if (!existsSync(uninstaller)) throw new Error('安装后未找到卸载程序')
  const result = spawnSync(process.execPath, ['scripts/test-packaged.mjs', ...process.argv.slice(2)], {
    stdio: 'inherit', windowsHide: true, env: { ...process.env, CHATSUPI_PACKAGED_EXE: executable },
  })
  if (result.status !== 0) throw new Error('安装后集成测试失败')
} catch (error) {
  failure = error
}
if (existsSync(uninstaller)) {
  const uninstall = spawnSync(uninstaller, ['/S', `_?=${directory}`], { timeout: 120_000, windowsHide: true })
  if (uninstall.status !== 0 || existsSync(join(directory, 'ChatsuPi.exe'))) throw new AggregateError([failure, new Error(`测试安装卸载失败，请手动清理 ${directory}`)])
}
await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
if (failure) throw failure
console.log('NSIS 安装、安装目录内运行及卸载验证通过')
