import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const executable = resolve('release/win-unpacked/ChatsuPi.exe')
if (!existsSync(executable)) throw new Error('请先执行 bun run package 生成 Windows 产物')
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test'], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, CHATSUPI_PACKAGED_EXE: executable },
})
process.exit(result.status ?? 1)
