import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const root = dirname(require.resolve('electron/package.json'))
const version = require('electron/package.json').version
function installed() {
  try {
    const binary = readFileSync(join(root, 'path.txt'), 'utf8')
    return binary && existsSync(join(root, 'dist', binary)) && readFileSync(join(root, 'dist/version'), 'utf8').trim().replace(/^v/, '') === version
  } catch { return false }
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['inherit', 'inherit', 'pipe'] })
    let diagnostic = ''
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk)
      diagnostic = (diagnostic + chunk).slice(-4096)
    })
    child.once('error', reject)
    child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${command} 退出：${signal ?? code}`, { cause: diagnostic })))
  })
}

const platform = process.env.ELECTRON_INSTALL_PLATFORM || process.env.npm_config_platform || process.platform
const arch = process.env.ELECTRON_INSTALL_ARCH || process.env.npm_config_arch || process.arch
console.log(`[1/3] 检查 Electron ${version} (${platform}-${arch})`)
console.log(installed() ? '[2/3] 已找到本地运行环境，正在复核' : '[2/3] 正在准备 Electron。没有缓存时需从 GitHub 下载，请稍候…')
try {
  // 交给官方脚本判断缓存、平台和校验结果，不跳过安装器的检查。
  await run(process.execPath, ['--import', new URL('./electron-progress.mjs', import.meta.url).href, join(root, 'install.js')])
} catch (error) {
  const reason = /checksum|sumchecker/i.test(error.cause) ? '校验失败，请核对下载来源，勿跳过校验。'
    : /HTTPError|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT/i.test(error.cause) ? '下载失败，请检查 GitHub 连接和网络设置。'
      : '安装失败，请根据上方错误检查平台、磁盘空间和目录权限。'
  throw new Error(`Electron ${reason}修复后重新运行 bun install --frozen-lockfile。`)
}
console.log('[3/3] 正在为 Electron 编译 better-sqlite3…')
try {
  await run('bun', ['run', 'rebuild:native'])
} catch {
  throw new Error('原生模块编译失败，请检查 Python、C++ 构建工具和 Electron 头文件下载。修复后运行 bun run rebuild:native。')
}
console.log('ChatsuPi 安装完成，运行 bun run dev 启动。')
