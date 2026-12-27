import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const target = process.env.CHATSUPI_PACKAGED_EXE ?? (process.platform === 'win32' ? 'release/win-unpacked/ChatsuPi.exe' : null)
if (!target) throw new Error('请通过 CHATSUPI_PACKAGED_EXE 指定当前平台的打包程序路径')
const executable = resolve(target)
if (!existsSync(executable)) throw new Error('打包程序不存在，请先构建当前平台产物')
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, CHATSUPI_PACKAGED_EXE: executable },
})
process.exit(result.status ?? 1)
