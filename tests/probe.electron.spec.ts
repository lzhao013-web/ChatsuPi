import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ProbeConfig } from '@chatsupi/core/contracts'
import { captureWindow } from './fixtures/capture-window'

const fakeKey = 'chatsupi-test-key-not-real-73f21'
let dataDir: string
let app: ElectronApplication
let page: Page
let endpoint: string
let requests: Record<string, unknown>[]
let responseMode: 'success' | 'hold' | 'tool' | 'error'
let heldResponses: Set<ServerResponse>
let server: ReturnType<typeof createServer>

function chunk(delta: object, finishReason: string | null): string {
  return `data: ${JSON.stringify({ id: 'probe', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`
}

async function launch() {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  env.CHATSUPI_USER_DATA = dataDir
  env.CHATSUPI_ENABLE_PROBE = '1'
  delete env.ELECTRON_RUN_AS_NODE
  const packaged = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({
    ...(packaged ? { executablePath: packaged } : {}),
    args: packaged ? [] : [resolve('apps/desktop')],
    cwd: packaged ? dataDir : process.cwd(),
    env,
  })
  page = await app.firstWindow()
  await page.getByRole('button', { name: '技术验证台', exact: true }).click()
  await expect(page.getByRole('heading', { name: '技术验证台' })).toBeVisible()
}

async function configure() {
  await page.getByLabel('接入路径').selectOption('openai-compatible')
  await page.getByLabel('接口地址').fill(endpoint)
  await page.getByLabel('模型 ID').fill('test-model')
  await page.getByLabel('API Key', { exact: true }).fill(fakeKey)
  await page.getByRole('textbox', { name: '系统指令', exact: true }).fill('新的系统规则')
  await page.getByLabel('用户文本').fill('已编辑的问题')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByTestId('credential-status')).toContainText('已加密保存')
}

test.beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'chatsupi-electron-'))
  requests = []; heldResponses = new Set(); responseMode = 'success'
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const part of request) chunks.push(Buffer.from(part))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
    if (responseMode === 'error') {
      response.writeHead(503, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: `do not leak ${fakeKey}`, type: 'server_error' } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    if (responseMode === 'tool') {
      response.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'write_file', arguments: '{}' } }] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n')
    } else {
      response.write(chunk({ role: 'assistant', content: '本地协议验证成功' }, null))
      if (responseMode === 'hold') {
        heldResponses.add(response)
        response.on('close', () => heldResponses.delete(response))
      } else response.end(chunk({}, 'stop') + 'data: [DONE]\n\n')
    }
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试服务未绑定端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
})

test.afterEach(async () => {
  for (const response of heldResponses) response.destroy()
  await app.close()
  server.closeAllConnections()
  await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()))
  await rm(dataDir, { recursive: true, force: true })
})

test('保存加密凭据、真实 SDK 请求、单次提交及重启读取', async () => {
  await configure()
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(1)
  await expect(page.getByTestId('run-record')).toContainText('成功')
  expect(requests).toHaveLength(1)
  expect(requests[0].messages).toEqual([
    { role: 'system', content: '新的系统规则' }, { role: 'user', content: '已编辑的问题' },
  ])
  const first = await page.evaluate(() => window.chatsupi.load())
  expect(JSON.stringify(first)).not.toContain(fakeKey)
  expect(first.records[0].payloadJson).toContain('新的系统规则')
  expect(first.versions.electron).toBe('45.3.2')
  expect(first.encryptionAvailable).toBe(true)
  await captureWindow(app, test.info().outputPath('technical-probe.png'))
  await app.close()
  expect((await readFile(join(dataDir, 'data', 'credentials', 'vault.sqlite'))).includes(Buffer.from(fakeKey))).toBe(false)
  await launch()
  await expect(page.getByTestId('credential-status')).toContainText('已加密保存')
  await expect(page.getByTestId('run-record')).toHaveCount(1)
  const restored = await page.evaluate(() => window.chatsupi.load())
  expect(restored.records).toEqual(first.records)
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(2)
  expect(requests).toHaveLength(2)
})

test('验证台历史超过 20 次可继续加载，读取历史不新增模型请求', async () => {
  await configure()
  await page.getByLabel('最大输出 Token', { exact: true }).fill('65536')
  await page.getByText('模型能力（可选）', { exact: true }).click()
  await page.getByLabel('上下文窗口 Token', { exact: true }).fill('262144')
  await page.getByLabel('模型输出能力上限 Token', { exact: true }).fill('131072')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.evaluate(async () => {
    for (let i = 0; i < 22; i++) {
      const run = await window.chatsupi.start()
      while (true) {
        const record = (await window.chatsupi.load()).records.find((item) => item.id === run.runId)
        if (record && record.status !== 'running') {
          if (record.status !== 'succeeded') throw new Error('合成请求未成功')
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
  })
  expect(requests).toHaveLength(22); expect(requests[0].max_tokens).toBe(65536)
  await page.reload()
  await expect(page.getByTestId('run-record')).toHaveCount(20)
  const first = await page.evaluate(() => window.chatsupi.history(null))
  expect(JSON.parse(first.records[0].inputJson).capabilities).toEqual({ contextWindow: 262144, maxOutputTokens: 131072 })
  const older = await page.evaluate((before) => window.chatsupi.history(before), first.next)
  expect(older.records).toHaveLength(2); expect(older.next).toBeNull()
  await page.getByRole('button', { name: '加载更早记录', exact: true }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(22)
  expect(requests).toHaveLength(22)
})

test('关闭系统指令、assistant 结尾及空历史不会被补写', async () => {
  await configure()
  await page.getByLabel('启用系统指令').uncheck()
  await page.getByLabel('历史形态').selectOption('assistant')
  await page.getByLabel('历史内注入（可空）').fill('只在对话区的资料')
  await page.getByRole('button', { name: '保存设置' }).click()
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(1)
  const history = requests[0].messages as { role: string; content: string }[]
  expect(history.map(({ role }) => role)).toEqual(['user', 'user', 'assistant'])
  expect(history[1].content).toContain('只在对话区的资料')
  expect(JSON.stringify(requests[0])).not.toContain('新的系统规则')
  await page.getByLabel('历史形态').selectOption('empty')
  await page.getByRole('button', { name: '保存设置' }).click()
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(2)
  expect(requests[1].messages).toEqual([])
})

test('取消前保持运行锁，取消只提交一次，后续运行不共享信号', async () => {
  await configure(); responseMode = 'hold'
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByRole('status').filter({ hasText: '生成中' })).toContainText('本地协议验证成功')
  await page.reload()
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
  const duplicate = await page.evaluate(async () => {
    try { await window.chatsupi.start(); return 'unexpected' }
    catch { return 'rejected' }
  })
  expect(duplicate).toBe('rejected')
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(1)
  await expect(page.getByTestId('run-record')).toContainText('已取消')
  expect(requests).toHaveLength(1)
  responseMode = 'success'
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(2)
  await expect(page.getByTestId('run-record').first()).toContainText('成功')
})

test('工具响应和 SDK 错误不重试，不把凭据写入快照或错误', async () => {
  await configure(); responseMode = 'tool'
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toContainText('不支持的响应')
  expect(requests).toHaveLength(1)
  responseMode = 'error'
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(2)
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(await page.evaluate(() => window.chatsupi.load()))).not.toContain(fakeKey)
  await expect(page.getByTestId('run-record').first()).toContainText('供应商返回错误')
})

test('异常退出后保留请求记录并标记中断，不自动重新请求', async () => {
  await configure(); responseMode = 'hold'
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByRole('status').filter({ hasText: '生成中' })).toContainText('本地协议验证成功')
  const child = app.process()
  const exited = new Promise<void>((done) => child.once('exit', () => done()))
  const killed = spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  expect(killed.status).toBe(0)
  await exited
  for (const response of heldResponses) response.destroy()
  responseMode = 'success'
  await launch()
  await expect(page.getByTestId('run-record')).toHaveCount(1)
  await expect(page.getByTestId('run-record')).toContainText('异常中断')
  expect(requests).toHaveLength(1)
  const recovered = await page.evaluate(() => window.chatsupi.load())
  expect(recovered.records[0].payloadJson).toContain('已编辑的问题')
  // 全新 Chromium 配置的系统密钥可能尚未落盘。凭据解密失败必须明确提示，允许用户重新配置。
  await page.getByLabel('API Key', { exact: true }).fill(fakeKey)
  await page.getByRole('button', { name: '保存设置' }).click()
  await page.getByRole('button', { name: '发起一次真实请求' }).click()
  await expect(page.getByTestId('run-record')).toHaveCount(2)
  expect(requests).toHaveLength(2)
})

test('IPC 拒绝非法参数，界面无 Node 权限，新地址不复用旧凭据', async () => {
  await configure()
  const sandbox = await page.evaluate(() => ({
    node: 'require' in window,
    exposed: Object.keys(window.chatsupi).sort(),
  }))
  expect(sandbox.node).toBe(false)
  expect(sandbox.exposed).toEqual(['available', 'history', 'load', 'save', 'start', 'stop', 'subscribe'])
  const invalid = await page.evaluate(async () => {
    try { await window.chatsupi.save({ config: { sql: 'DROP TABLE credentials' } as unknown as ProbeConfig }); return '' }
    catch (error) { return error instanceof Error ? error.message : String(error) }
  })
  expect(invalid).toContain('设置格式不合法：config.provider：')
  expect(invalid).not.toContain('DROP TABLE credentials')
  expect(invalid).not.toContain('Error invoking remote method')
  await page.getByLabel('接口地址').fill('https://example.invalid/v1')
  await page.getByRole('button', { name: '保存设置' }).click()
  await expect(page.getByTestId('credential-status')).toContainText('尚未保存凭据')
  await expect(page.getByRole('button', { name: '发起一次真实请求' })).toBeDisabled()
  expect(requests).toHaveLength(0)
})
