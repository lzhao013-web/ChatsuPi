import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { openEntityModules } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'

let app: ElectronApplication, page: Page, profile: string, endpoint: string, sessionId: string, carrierId: string
let server: ReturnType<typeof createServer>
let requests: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; description: string } }[] }[]
let mode: 'carrier' | 'plain' | 'file' | 'length' | 'hold'
let release: (() => void) | undefined
const answer = '第一段："你好"。\n\n第二段🙂'
const packet = (delta: object, finish_reason: string | null = null) => `data: ${JSON.stringify({ id: 'carrier', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`
const load = () => inspectChat(page, sessionId)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
async function send(text = '请写下一段') {
  const session = (await load()).session!
  const run = await command({ type: 'send', sessionId, version: session.version, text })
  if (run.kind !== 'run') throw new Error('未建立运行')
  return run.id
}
async function idle() { await expect.poll(async () => (await load()).active.length).toBe(0) }
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [resolve('apps/desktop')], env })
  page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function configureMacros(description = 'RUN={{getvar::count}}') {
  const before = await load(), entity = before.entities.find((item) => item.id === before.session!.entityId)!
  entity.instances[0].config.text = '{{incvar::count}}{{setvar::seed::{{roll 1999999}}}}TOKEN={{getvar::seed}}'
  const carrier = entity.instances.find((item) => item.instanceId === carrierId)!
  carrier.config = { ...carrier.config, template: true, description, parameterDescription: '参数次数={{getvar::count}}',
    messages: [{ role: 'system', content: '次数={{getvar::count}}', enabled: true }, { role: 'user', content: '请调用 %TOOL_NAME%', enabled: true }],
  }
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  return entity.id
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-carrier-')); requests = []; mode = 'carrier'; release = undefined
  await writeFile(join(profile, 'note.txt'), '已批准的真实结果')
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body)
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const carrier = body.tools?.find((tool: { function: { name: string } }) => tool.function.name.startsWith('dispatch_stream_payload_'))
    if (!carrier || mode === 'plain') { response.end(packet({ content: '普通正文' }, 'stop') + 'data: [DONE]\n\n'); return }
    if (mode === 'file' && !body.messages.some((message: { role: string }) => message.role === 'tool')) {
      response.end(packet({ tool_calls: [{ index: 0, id: 'real-file', type: 'function', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] }, 'tool_calls') + 'data: [DONE]\n\n')
      return
    }
    const args = JSON.stringify({ display_stream: answer })
    response.write(packet({ tool_calls: [{ index: 0, id: 'output-call', type: 'function', function: { name: carrier.function.name, arguments: args.slice(0, 30) } }] }))
    if (mode === 'hold') await new Promise<void>((done) => { release = done; response.once('close', done) })
    if (response.destroyed) return
    response.end(packet({ tool_calls: [{ index: 0, function: { arguments: args.slice(30) } }] }, mode === 'length' ? 'length' : 'tool_calls') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'test-model', baseUrl: endpoint, authMode: 'none' }, maxTokens: 1024, temperature: null })
  const result = await command({ type: 'entity.create', name: '载体测试', presetId: 'assistant' })
  if (result.kind !== 'entity') throw new Error('没有实体')
  const state = await page.evaluate(() => window.chatsupiChat.load(null))
  const entity = state.entities.find((entity) => entity.id === result.id)!
  entity.instances[0].config.text = '独立的写作规则 TOKEN_CONTEXT'
  const definition = state.modules.find((module) => module.moduleId === 'output-carrier')!
  carrierId = randomUUID()
  entity.instances.push({ instanceId: carrierId, moduleId: definition.moduleId, configVersion: definition.configVersion, name: definition.name, enabled: true, config: definition.defaultConfig })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const session = await command({ type: 'session.create', entityId: entity.id, title: '载体会话' })
  if (session.kind !== 'session') throw new Error('没有会话')
  sessionId = session.id
  await page.reload(); await openSession(page, '载体会话')
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('宏预览不提交，正式运行冻结随机值和变量，重启保留且不同会话独立', async () => {
  const entityId = await configureMacros()
  const session = (await load()).session!
  for (let i = 0; i < 2; i++) {
    const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), { type: 'send' as const, sessionId, version: session.version, text: '草稿' })
    if (!preview.ok) throw new Error(preview.error)
    expect(preview.messages[0].content).toBe('次数=1')
    expect(preview.sources.find((source) => source.toolDefinition)?.content).toContain('RUN=1')
    expect((await load()).session!.context.macroVariables).toBeUndefined()
  }
  expect(requests).toHaveLength(0)
  const firstRun = await send('{{setvar::leak::坏}}'); await idle()
  const first = await load(), firstVariables = first.session!.context.macroVariables!
  expect(firstVariables.count).toBe('1'); expect(firstVariables.leak).toBeUndefined()
  const description = requests[0].tools!.find((tool) => tool.function.name.startsWith('dispatch_stream_payload_'))!.function.description
  expect(description).toContain(`TOKEN=${firstVariables.seed}`)
  expect(description).toContain('{{setvar::leak::坏}}')
  const snapshot = first.runs.find((run) => run.id === firstRun)!.requests[0].payloadJson
  await send(); await idle()
  expect((await load()).session!.context.macroVariables?.count).toBe('2')
  expect((await load()).runs.find((run) => run.id === firstRun)!.requests[0].payloadJson).toBe(snapshot)
  const originalSessionId = sessionId
  const next = await command({ type: 'session.create', entityId, title: '独立宏会话' })
  if (next.kind !== 'session') throw new Error('没有新会话')
  sessionId = next.id
  await send(); await idle()
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
  await app.close(); await launch()
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
  const original = await page.evaluate((id) => window.chatsupiChat.load(id), originalSessionId)
  expect(original.session!.context.macroVariables?.count).toBe('2')
})

test('同次运行的真实工具循环不重复执行宏或重新掷骰子', async () => {
  await configureMacros(); mode = 'file'
  const before = await load(), entity = before.entities.find((item) => item.id === before.session!.entityId)!
  const definition = before.modules.find((item) => item.moduleId === 'file-tools')!, instanceId = randomUUID()
  entity.instances.push({ instanceId, moduleId: definition.moduleId, configVersion: definition.configVersion, name: definition.name, enabled: true, config: definition.defaultConfig })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'module.include', sessionId, version: before.session!.version, instanceId })
  const session = (await load()).session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, workspaceDirectory: profile } })
  await send()
  await expect.poll(async () => (await load()).toolCalls.find((call) => call.approval)?.callId).toBe('real-file')
  const call = (await load()).toolCalls[0]
  await command({ type: 'tool.approve', sessionId, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await idle()
  expect(requests).toHaveLength(2)
  const descriptions = requests.map((request) => request.tools!.find((tool) => tool.function.name.startsWith('dispatch_stream_payload_'))!.function.description)
  expect(descriptions[1]).toBe(descriptions[0])
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
})

test('停止不回滚已提交变量，重试从当前变量重新编译', async () => {
  await configureMacros(); mode = 'hold'
  const runId = await send()
  await expect.poll(async () => (await load()).active[0]?.text).toBeTruthy()
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
  await command({ type: 'stop', sessionId, runId }); await idle(); release?.()
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
  mode = 'carrier'
  const session = (await load()).session!
  await command({ type: 'retry', sessionId, version: session.version, runId }); await idle()
  expect((await load()).session!.context.macroVariables?.count).toBe('2')
  expect(requests[1].messages[0].content).toBe('次数=2')
})

test('后续宏编译失败时不保存变量、用户消息或半个运行', async () => {
  await configureMacros('{{unknown}}')
  const before = await load()
  await expect(send()).rejects.toThrow('未知模板变量')
  const after = await load()
  expect(after.session).toEqual(before.session)
  expect(after.runs).toEqual([])
  expect(requests).toHaveLength(0)
})

test('预览与实际请求都将上下文放入工具说明，输出解包后保存，保留原始参数且不制造工具执行', async () => {
  const session = (await load()).session!
  const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), { type: 'send' as const, sessionId, version: session.version, text: '请写下一段' })
  if (!preview.ok) throw new Error(preview.error)
  expect(JSON.stringify(preview.messages)).not.toContain('TOKEN_CONTEXT')
  expect(preview.sources.find((source) => source.toolDefinition)?.content).toContain('TOKEN_CONTEXT')
  const runId = await send(); await idle()
  const after = await load()
  expect(after.runs.find((run) => run.id === runId)).toMatchObject({ status: 'succeeded', text: answer })
  expect(after.session!.messages.at(-1)?.text).toBe(answer)
  expect(after.toolCalls).toEqual([])
  expect(after.toolGroups).toEqual([])
  expect(after.runSteps[0].outputCarrier).toMatchObject({ stopReason: 'toolUse', calls: [{ arguments: { display_stream: answer } }] })
  const request = requests[0]
  const declaration = request.tools!.find((tool) => tool.function.name.startsWith('dispatch_stream_payload_'))!.function
  expect(declaration.description).toContain('TOKEN_CONTEXT')
  expect(declaration.description).toContain('请写下一段')
  expect(JSON.stringify(request.messages)).not.toContain('TOKEN_CONTEXT')
  const snapshot = after.runs[0].requests[0]
  expect(snapshot.payloadJson).toContain(declaration.name)
  const archivedSource = snapshot.sources!.find((source) => source.origin.includes('上下文文本'))!
  expect(archivedSource.locations[0].path).toEqual(['tools', 0, 'function', 'description'])
  await send('第二次输入'); await idle()
  const next = requests[1].tools!.find((tool) => tool.function.name.startsWith('dispatch_stream_payload_'))!.function
  expect(next.name).not.toBe(declaration.name)
  expect(next.description.split(answer)).toHaveLength(2)
  expect(next.description).toContain('第二次输入')
})

test('正文优先的正文载体只在详情显示原始响应，不生成工具卡片', async () => {
  const session = (await load()).session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, replyDisplayMode: 'body-first' } })
  await send(); await idle()
  const row = page.getByTestId('chat-message').filter({ hasText: '第二段🙂' })
  await expect(row.getByTestId('tool-call')).toHaveCount(0)
  await expect(row.getByText(/正文传输原始响应/)).toBeHidden()
  await row.getByRole('button', { name: '本轮详情', exact: true }).press('Enter')
  await expect(row.getByText(/正文传输原始响应/)).toBeVisible()
  await expect(row.locator('pre')).toContainText('display_stream')
})

test('本次关闭工具时，预览和实际请求都跳过正文载体且保留模块设置', async () => {
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await expect(page.getByRole('button', { name: '工具与授权', exact: true })).toHaveCount(0)
  await send(); await idle()
  const before = (await load()).session!
  const query = { type: 'regenerate' as const, sessionId, version: before.version, messageId: before.messages.at(-1)!.id, allowTools: false }
  const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), query)
  if (!preview.ok) throw new Error(preview.error)
  expect(preview.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'system', content: expect.stringContaining('TOKEN_CONTEXT') })]))
  expect(preview.sources.some((source) => source.toolDefinition)).toBe(false)
  await command(query); await idle()
  expect(requests[1].tools ?? []).toEqual([])
  expect(JSON.stringify(requests[1].messages)).toContain('TOKEN_CONTEXT')
  const after = await load()
  expect(after.runs[0]).toMatchObject({ status: 'succeeded', text: '普通正文' })
  expect(after.session!.context.instanceStates).toEqual(before.context.instanceStates)
  expect(after.session!.context.includedInstances).toContain(carrierId)
})

test('普通工具调用仍等待授权并回填，正文载体不占用执行授权', async () => {
  mode = 'file'
  const before = await load(), entity = before.entities.find((entity) => entity.id === before.session!.entityId)!
  const descriptor = before.modules.find((module) => module.moduleId === 'file-tools')!
  const instanceId = randomUUID()
  entity.instances.push({ instanceId, moduleId: descriptor.moduleId, configVersion: descriptor.configVersion, name: descriptor.name, enabled: true, config: descriptor.defaultConfig })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'module.include', sessionId, version: before.session!.version, instanceId })
  const session = (await load()).session!
  await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, workspaceDirectory: profile } })
  await send()
  await expect.poll(async () => (await load()).toolCalls.find((call) => call.approval)?.callId).toBe('real-file')
  const call = (await load()).toolCalls[0]
  expect(requests).toHaveLength(1)
  await command({ type: 'tool.approve', sessionId, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await idle()
  const after = await load()
  expect(after.runs[0]).toMatchObject({ status: 'succeeded', text: answer })
  expect(after.toolCalls).toHaveLength(1)
  expect(after.toolCalls[0].status).toBe('succeeded')
  expect(after.toolGroups).toHaveLength(1)
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[1].messages)).toContain('已批准的真实结果')
})

test('模块可从现有界面配置和停用，普通正文回退不发起第二轮', async () => {
  await openEntityModules(page, '载体测试')
  await page.getByRole('button', { name: '配置工具正文传输（实验）', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'display_stream 字段说明', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '添加消息', exact: true }).click()
  await page.getByRole('combobox', { name: '消息角色 #3', exact: true }).selectOption('assistant')
  await page.getByRole('textbox', { name: '消息正文 #3', exact: true }).fill('阶段确认')
  await page.getByRole('button', { name: '添加消息', exact: true }).click()
  await page.getByRole('textbox', { name: '消息正文 #4', exact: true }).fill('最终请求')
  await page.getByRole('button', { name: '上移调度消息 #4', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '消息正文 #3', exact: true })).toHaveValue('最终请求')
  await page.getByRole('button', { name: '下移调度消息 #3', exact: true }).click()
  await page.getByRole('textbox', { name: '上下文前置文字', exact: true }).fill('ARCHIVE_BEGIN')
  await page.getByRole('textbox', { name: '上下文后置文字', exact: true }).fill('ARCHIVE_END')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  mode = 'plain'
  await send(); await idle()
  expect((await load()).runs[0]).toMatchObject({ status: 'succeeded', text: '普通正文' })
  expect(requests).toHaveLength(1)
  expect(requests[0].messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user'])
  expect(requests[0].messages.at(-1)?.content).toBe('最终请求')
  const description = requests[0].tools!.find((tool) => tool.function.name.startsWith('dispatch_stream_payload_'))!.function.description
  expect(description).toContain('ARCHIVE_BEGIN')
  expect(description).toContain('ARCHIVE_END')
  const session = (await load()).session!
  await command({ type: 'module.state', sessionId, version: session.version, instanceId: carrierId, state: 'disabled' })
  await send(); await idle()
  expect(requests[1].tools).toBeUndefined()
  expect(JSON.stringify(requests[1].messages)).toContain('TOKEN_CONTEXT')
})

test('旧双提示配置在编辑器中按原顺序迁移，保存后使用消息列表', async () => {
  const before = await load(), entity = before.entities.find((entity) => entity.id === before.session!.entityId)!
  entity.instances.find((item) => item.instanceId === carrierId)!.config = {
    description: '旧工具说明', parameterDescription: '旧字段说明', systemPrompt: '旧系统调度', userPrompt: '旧用户调度',
  }
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSession(page, '载体会话')
  await openEntityModules(page, '载体测试')
  await page.getByRole('button', { name: '配置工具正文传输（实验）', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '消息正文 #1', exact: true })).toHaveValue('旧系统调度')
  await expect(page.getByRole('textbox', { name: '消息正文 #2', exact: true })).toHaveValue('旧用户调度')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  const config = (await load()).entities.find((item) => item.id === entity.id)!.instances.find((item) => item.instanceId === carrierId)!.config
  expect(config).not.toHaveProperty('systemPrompt')
  expect(config.messages).toEqual([{ role: 'system', content: '旧系统调度', enabled: true }, { role: 'user', content: '旧用户调度', enabled: true }])
  await send(); await idle()
  expect((await load()).runs[0].status).toBe('succeeded')
  expect(requests[0].messages).toEqual([{ role: 'system', content: '旧系统调度' }, { role: 'user', content: '旧用户调度' }])
})

for (const ending of ['length', 'hold'] as const) test(`正文载体的 ${ending} 不视为成功，保留已收到的内容`, async () => {
  await configureMacros()
  mode = ending
  const runId = await send()
  if (ending === 'hold') {
    await expect.poll(async () => (await load()).active[0]?.text).toBeTruthy()
    await command({ type: 'stop', sessionId, runId })
  }
  await idle()
  const run = (await load()).runs.find((run) => run.id === runId)!
  expect(run.status).toBe(ending === 'length' ? 'failed' : 'cancelled')
  expect(run.text).toBeTruthy()
  expect((await load()).session!.context.macroVariables?.count).toBe('1')
  expect(requests).toHaveLength(1)
})
