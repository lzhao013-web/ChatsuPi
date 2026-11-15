import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { createServer } from 'node:net'
import { setTimeout, clearTimeout } from 'node:timers'

const profile = await mkdtemp(join(tmpdir(), 'chatsupi-dev-'))
const portProbe = createServer()
await new Promise((done) => portProbe.listen(0, '127.0.0.1', done))
const port = portProbe.address().port
await new Promise((done) => portProbe.close(done))
const child = spawn(process.execPath, [resolve('node_modules/electron-vite/dist/cli.js'), 'dev', '--remoteDebuggingPort', String(port)], {
  cwd: resolve('apps/desktop'), env: { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_ENABLE_PROBE: '0', CHATSUPI_TEST_BACKGROUND: process.env.CHATSUPI_TEST_BACKGROUND ?? '1' }, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
})
let browser
try {
  const ws = await new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error('开发窗口启动超时')), 60_000)
    const inspect = (data) => {
      const text = data.toString()
      process.stdout.write(text)
      const match = text.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) { clearTimeout(timer); accept(match[1]) }
    }
    child.stdout.on('data', inspect); child.stderr.on('data', inspect)
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`开发进程提前退出：${code}`)) })
  })
  browser = await chromium.connectOverCDP(ws)
  const context = browser.contexts()[0]
  const page = context.pages()[0] ?? await context.waitForEvent('page')
  page.on('pageerror', (error) => console.error(error.message))
  await page.getByRole('heading', { name: 'ChatsuPi', exact: true }).waitFor({ timeout: 15_000 })
  const state = await page.evaluate(() => globalThis.chatsupiChat.load(null))
  if (!state.global || !state.modules.some((module) => module.moduleId === 'file-tools')) throw new Error('正式聊天服务或工具注册不可用')
  if (await page.evaluate(() => globalThis.chatsupi.available)) throw new Error('正常开发启动不应默认开放验证台')
  console.log('开发窗口和受限 IPC 验证通过')
} finally {
  if (browser) await browser.close()
  if (child.exitCode === null) {
    const exited = new Promise((done) => child.once('exit', done))
    if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    else process.kill(-child.pid, 'SIGTERM')
    await exited
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
