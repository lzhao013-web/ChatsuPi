import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import type { ChatCommand, Entity } from '@chatsupi/core/chat-contracts'
import type { ModelSettings } from '@chatsupi/core/model'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'
import { openEntityModules } from './fixtures/entity-actions'
import { audio } from './fixtures/speech-audio'

let profile: string, directory: string, app: ElectronApplication, page: Page, endpoint: string
let server: ReturnType<typeof createServer>, failure = false, generatedPng: Buffer | undefined
let imageEdits: Buffer[]
let mediaGate: ((kind: 'image' | 'speech') => Promise<'fail' | void>) | undefined
let responsePlan: ('tool' | 'answer' | 'failure')[], batchSize: number, toolText: string, toolNames: string[], answerText: string
let requests: { tools?: { function: { name: string; description?: string; parameters?: unknown } }[]; messages: { role: string; content: unknown }[] }[]
const fileArgs = (name: string): object => name === 'search_files' ? { path: '.', query: 'TOKEN_E2E_42' } : { path: name === 'list_directory' ? '.' : 'note.txt' }
let toolArgs: (name: string) => object
let toolThinking: string
let holdAfterTool: boolean | string, releaseModelResponse: (() => void) | undefined
const packet = (delta: object, finish: string | null) => `data: ${JSON.stringify({ id: 'tools', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }; delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow(); await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
const openSidebarGuide = (name = 'AI 向导') => page.getByRole('navigation', { name: '实体和会话' }).getByRole('button', { name, exact: true }).click()
const contextTools = () => page.getByRole('complementary', { name: '会话上下文', exact: true }).getByRole('button', { name: '工具与授权', exact: true })
async function openContextTools() {
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await contextTools().click()
}
const load = (id: string | null = null) => inspectChat(page, id)
async function edit(id: string, input: Record<string, unknown>) {
  const version = (await load(id)).session!.version
  return page.evaluate((input) => window.chatsupiChat.command(input as ChatCommand), { ...input, sessionId: id, version })
}
async function setup(presetId: string | null = 'assistant', requestMode?: ModelSettings['requestMode']) {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null, requestMode })
  const created = await command({ type: 'entity.create', presetId, name: '工具验收实体' }); if (created.kind !== 'entity') throw new Error('实体创建失败')
  const entity = (await load()).entities.find((item) => item.id === created.id)!
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'file-tools', name: '测试文件工具', configVersion: 2, enabled: true, config: { read: true, list: true, search: true } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const session = await command({ type: 'session.create', entityId: entity.id, title: '工具验收会话' }); if (session.kind !== 'session') throw new Error('会话创建失败')
  const current = (await load(session.id)).session!
  await command({ type: 'session.settings', sessionId: current.id, version: current.version, settings: { ...current.settings, workspaceDirectory: directory } })
  return { id: session.id, entity }
}
async function enableImageInput(id: string) {
  const state = await load(id), profile = state.session!.settings.modelProfileId
  await command({ type: 'global.save', config: { ...state.global, chatPreferences: { ...state.global.chatPreferences, autoSessionTitle: false }, models: state.global.models.map(m => m.id === profile ? { ...m, capabilities: { ...m.capabilities, imageInput: true } } : m) } })
}
async function waiting(id: string) {
  await expect.poll(async () => (await load(id)).toolCalls.find((call) => call.approval)?.callId).toBeTruthy()
  return (await load(id)).toolCalls.find((call) => call.approval)!
}
async function finish(id: string, runId: string) {
  await expect.poll(async () => (await load(id)).runs.find((run) => run.id === runId)?.status).not.toBe('running')
  return load(id)
}
async function runWithApproval(id: string, remember = false) {
  const result = await edit(id, { type: 'send', text: '读取 note.txt' }); if (result.kind !== 'run') throw new Error('运行创建失败')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: remember ? { duration: 'session', range: 'resource' } : 'once' })
  return finish(id, result.id)
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-tool-e2e-')); directory = join(profile, 'authorized'); await mkdir(directory)
  await writeFile(join(directory, 'note.txt'), '合成工具资料 TOKEN_E2E_42')
  holdAfterTool = false; releaseModelResponse = undefined; mediaGate = undefined
  requests = []; failure = false; generatedPng = undefined; imageEdits = []; responsePlan = []; batchSize = 1; toolText = ''; toolThinking = ''; toolNames = ['read_file']; toolArgs = fileArgs; answerText = '已根据工具结果回答 TOKEN_E2E_42'
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    if (request.url === '/v1/audio/speech' && mediaGate) {
      if (await mediaGate('speech') === 'fail') {
        response.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: '音色不可用' } }))
      } else response.writeHead(200, { 'content-type': 'audio/wav' }).end(audio())
      return
    }
    if (request.url === '/v1/images/generations' || request.url === '/v1/images/edits') {
      await mediaGate?.('image')
      if (!generatedPng) {
        response.writeHead(429, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: `今日绘图额度已耗尽 ${request.headers.authorization?.slice(7) ?? ''}` }, debug: 'private-debug-data' }))
        return
      }
      if (request.url === '/v1/images/edits') imageEdits.push(Buffer.concat(chunks))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ b64_json: generatedPng.toString('base64') }] }))
      return
    }
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body)
    const hasResult = body.messages.some((message: { role: string }) => message.role === 'tool')
    const planned = responsePlan.shift()
    if (holdAfterTool && hasResult) {
      if (typeof holdAfterTool === 'string') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(packet({ role: 'assistant', reasoning_content: holdAfterTool }, null))
      }
      await new Promise<void>((release) => { releaseModelResponse = release; response.once('close', release) })
    }
    if (response.destroyed) return
    if (planned === 'failure' || (failure && hasResult)) { response.writeHead(503, { 'content-type': 'application/json' }); response.end('{"error":{"message":"synthetic error"}}'); return }
    if (body.stream !== false && !response.headersSent) response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (message: object, finish_reason: string) => {
      if (body.stream === false) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ id: 'tools', choices: [{ index: 0, message, finish_reason }] }))
      } else response.end(packet(message, finish_reason) + 'data: [DONE]\n\n')
    }
    if (planned === 'tool' || (planned === undefined && !hasResult && body.tools?.length)) {
      const toolCalls = Array.from({ length: batchSize }, (_, index) => {
        const name = toolNames[index % toolNames.length]
        const args = toolArgs(name)
        return { index, id: `call-${requests.length}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }
      })
      if (toolThinking && body.stream !== false) response.write(packet({ role: 'assistant', reasoning_content: toolThinking }, null))
      send({ role: 'assistant', ...(toolText ? { content: toolText } : {}), ...(toolThinking && body.stream === false ? { reasoning_content: toolThinking } : {}), tool_calls: toolCalls }, 'tool_calls')
    }
    else send({ role: 'assistant', content: answerText }, 'stop')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('地址不可用')
  endpoint = `http://127.0.0.1:${address.port}/v1`; await launch()
})
test.afterEach(async () => {
  releaseModelResponse?.()
  await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})
test('内置向导：启动时已有唯一向导，首次并行打开只建一段单聊，改名重启仍续聊', async () => {
  const initial = await load()
  expect(initial.entities).toEqual([expect.objectContaining({ id: initial.guideEntityId, name: 'ChatsuPi 向导' })])
  expect(initial.sessions).toEqual([])
  const legacy = await command({ type: 'entity.create', name: 'ChatsuPi 向导', presetId: 'assistant' })
  if (legacy.kind !== 'entity') throw new Error('未建旧向导')
  const old = (await load()).entities.find(e => e.id === legacy.id)!
  await command({ type: 'entity.save', ...old, instances: [...old.instances, { instanceId: randomUUID(), moduleId: 'configuration-tools', configVersion: 1, name: '旧配置工具', config: {}, enabled: true }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const original = await command({ type: 'session.create', entityId: legacy.id, title: '旧向导聊天' })
  if (original.kind !== 'session') throw new Error('未建旧会话')
  const before = await load(original.id)
  const [first, repeated] = await Promise.all([command({ type: 'guide.open' }), command({ type: 'guide.open' })])
  if (first.kind !== 'session') throw new Error('未打开内置向导')
  expect(repeated).toEqual(first)
  const firstView = await load(first.id), guide = firstView.currentEntity!
  expect(guide.id).toBe(initial.guideEntityId); expect(firstView.guideEntityId).toBe(guide.id); expect(guide.id).not.toBe(legacy.id)
  expect(firstView.sessions.filter(s => s.entityId === guide.id)).toHaveLength(1)
  expect(firstView.entities.find(e => e.id === legacy.id)).toEqual(before.currentEntity)
  await expect(command({ type: 'guide.open', resumeSessionId: original.id })).rejects.toThrow('不再是内置向导的单聊')
  await command({ type: 'entity.save', ...guide, name: '我的内置向导', confirmedRemovedIds: [], confirmedSessionIds: [] })
  await command({ type: 'session.rename', sessionId: first.id, title: '上次读到这里' })
  await edit(first.id, { type: 'message.insert', role: 'user', text: '继续保留这条向导记录' })
  const second = await command({ type: 'session.create', entityId: guide.id, title: '另一段向导单聊' })
  if (second.kind !== 'session') throw new Error('未建第二段向导单聊')
  expect(await command({ type: 'guide.open' })).toEqual(second)
  await page.reload(); await openSession(page, '上次读到这里'); await openSession(page, '旧向导聊天')
  await app.close(); await launch()
  await openSidebarGuide('我的内置向导')
  await expect(page.getByRole('heading', { name: '上次读到这里' })).toBeVisible()
  await expect(page.getByText('继续保留这条向导记录', { exact: true })).toBeVisible()
  expect((await load(original.id)).session).toEqual(before.session)
  expect((await load(first.id)).currentEntity!.name).toBe('我的内置向导')
  await edit(first.id, { type: 'session.delete' }); expect(await command({ type: 'guide.open' })).toEqual(second)
  await edit(second.id, { type: 'session.members', memberIds: [guide.id, legacy.id], situation: '' })
  const replacement = await command({ type: 'guide.open' }); if (replacement.kind !== 'session') throw new Error('未打开单聊')
  expect(replacement.id).not.toBe(second.id)
  const fresh = await load(replacement.id)
  expect(fresh.currentEntity!.id).toBe(guide.id); expect(fresh.session!.scene).toBeUndefined(); expect(fresh.session!.messages).toEqual([])
  expect(requests).toEqual([])
})

test('实验性设置重置 AI 向导：保留原实体、对话和设置草稿，新向导不继承授权', async () => {
  const { id: target } = await setup()
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, appearance: { theme: 'light', background: await darkBackground(), backgroundWash: 0 } } })
  const opened = await command({ type: 'guide.open' })
  if (opened.kind !== 'session') throw new Error('未打开向导')
  const original = (await load(opened.id)).currentEntity!
  const instances = original.instances.map(item => item.name === '向导工作方式' ? { ...item, config: { ...item.config, text: '先列出摘要。' } } : item)
  await command({ type: 'entity.save', ...original, name: '我的配置顾问', instances, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const runId = await proposeSetting(opened.id, { kind: 'session', target }, 'inspect_configuration_target')
  const pending = await waiting(opened.id)
  await command({ type: 'tool.approve', sessionId: opened.id, runId, callId: pending.callId, approvalId: pending.approval!.id, decision: { duration: 'entity', range: 'all' } })
  const before = await finish(opened.id, runId)
  expect(before.toolGrants).toHaveLength(1)
  await page.reload()
  await openSidebarGuide('我的配置顾问')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置' })
  await settings.getByRole('button', { name: '实验性', exact: true }).click()
  const reset = settings.getByRole('button', { name: '重置 AI 向导', exact: true })
  const dialog = page.getByRole('alertdialog', { name: '重置 AI 向导？' })
  await expect(reset).toBeVisible()
  await expect(settings).toHaveAttribute('data-theme', 'dark')
  await captureWindow(app, test.info().outputPath('guide-reset.png'))
  await reset.press('Enter')
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect((await load()).guideEntityId).toBe(original.id)
  const hide = settings.getByRole('switch', { name: '隐藏实验性模块' })
  await hide.press('Space')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 560))
  await page.setViewportSize({ width: 480, height: 560 })
  await reset.focus()
  const guideSection = settings.getByRole('region', { name: 'AI 向导', exact: true })
  await guideSection.evaluate(el => el.scrollIntoView({ block: 'end', behavior: 'instant' }))
  await expect(guideSection).toBeInViewport({ ratio: 1 })
  expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('guide-reset-narrow.png'))
  await reset.press('Enter')
  await expect(dialog).toContainText('普通实体')
  await expect(dialog).toHaveAttribute('data-theme', 'dark')
  await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
  await captureWindow(app, test.info().outputPath('guide-reset-confirm.png'))
  await dialog.getByRole('button', { name: '确认重置' }).press('Enter')
  await expect(settings.getByRole('status')).toContainText('已重置')
  await expect(hide).not.toBeChecked()
  const after = await load(opened.id)
  expect(after.global).toEqual(before.global)
  expect(after.currentEntity).toEqual(before.currentEntity)
  expect(after.session).toEqual(before.session)
  expect(after.pinnedEntityIds).toEqual([after.guideEntityId])
  expect(after.guideEntityId).not.toBe(original.id)
  expect(after.sessions.some(s => s.entityId === after.guideEntityId)).toBe(false)
  const fresh = after.entities.find(e => e.id === after.guideEntityId)!
  expect(fresh.instances.map(i => i.config)).toEqual(original.instances.map(i => i.config))
  await app.close(); await launch()
  expect((await load()).guideEntityId).toBe(fresh.id)
  await openSidebarGuide()
  await expect(page.getByRole('region', { name: 'AI 向导指引' })).toBeVisible()
  const id = (await load()).sessions.find(s => s.entityId === fresh.id)!.id
  expect((await load(id)).toolGrants).toEqual([])
  expect((await load(opened.id)).session).toEqual(before.session)
})

test('内置向导：删除后旧会话不能重新打开，重启只补建实体', async () => {
  const opened = await command({ type: 'guide.open' }); if (opened.kind !== 'session') throw new Error('未打开向导')
  const guide = (await load(opened.id)).currentEntity!
  await command({ type: 'entity.delete', id: guide.id, revision: guide.revision, confirmedSessionIds: [opened.id] })
  await expect(command({ type: 'guide.open', resumeSessionId: opened.id })).rejects.toThrow('内置向导已删除')
  expect((await load()).guideEntityId).toBeNull()
  await app.close(); await launch()
  const fresh = await load()
  expect(fresh.entities).toEqual([expect.objectContaining({ id: fresh.guideEntityId, name: 'ChatsuPi 向导' })])
  expect(fresh.guideEntityId).not.toBe(guide.id); expect(fresh.sessions).toEqual([])
})

test('内置向导：升级默认工作指令与面板指南，不改写自定义正文或其他实体', async () => {
  const opened = await command({ type: 'guide.open' }); if (opened.kind !== 'session') throw new Error('未打开向导')
  const guide = (await load(opened.id)).currentEntity!, original = guide.instances.find(i => i.name === '向导工作方式')!
  const legacy = '你是 ChatsuPi 向导。用户问用法时给出简明步骤，明确要求动手时调用合适的配置工具。区分实体默认值和本会话的修改，每次操作按用户指明的对象名称或草稿引用的 ID 确定范围，不沿用其他操作的目标。同名时让工具显示候选项，不猜测 ID。不知道目标状态就先检查。只依据真实工具结果报告完成、拒绝或失败。不要索取凭据或声称已经取得文件授权。'
  const working = { ...original, name: '我的工作规则', config: { ...original.config, text: legacy } }
  const recent = { ...original, instanceId: randomUUID(), config: { ...original.config, text: (await readFile('tests/fixtures/guide-instructions-before-scene-ownership.txt', 'utf8')).trimEnd() } }
  const custom = { ...working, instanceId: randomUUID(), config: { ...working.config, text: `${legacy}先列出摘要。` } }
  const reference = guide.instances.find(i => i.name === '向导使用说明')!
  const oldReference = { ...reference, config: { ...reference.config, text: await readFile('tests/fixtures/guide-before-tool-contracts.md', 'utf8') } }
  expect(oldReference.config.text.replaceAll('\r\n', '\n')).not.toBe(String(reference.config.text).replaceAll('\r\n', '\n'))
  await command({ type: 'entity.save', ...guide, instances: [...guide.instances.map(i => i === original ? working : i === reference ? oldReference : i), recent, custom], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const other = await command({ type: 'entity.create', name: guide.name, presetId: null }); if (other.kind !== 'entity') throw new Error('未建同名实体')
  const otherEntity = (await load()).entities.find(e => e.id === other.id)!
  await command({ type: 'entity.save', ...otherEntity, instances: [{ ...working, instanceId: randomUUID() }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const sessionBefore = (await load(opened.id)).session
  await app.close(); await launch()
  const upgraded = await load(opened.id)
  expect(upgraded.session).toEqual(sessionBefore)
  expect(upgraded.currentEntity!.instances.find(i => i.instanceId === original.instanceId)).toEqual({ ...working, config: original.config })
  expect(upgraded.currentEntity!.instances.find(i => i.instanceId === recent.instanceId)?.config).toEqual(original.config)
  expect(upgraded.currentEntity!.instances.find(i => i.instanceId === custom.instanceId)).toEqual(custom)
  expect(upgraded.currentEntity!.instances.find(i => i.instanceId === reference.instanceId)).toEqual(reference)
  expect(upgraded.entities.find(e => e.id === other.id)!.instances[0].config.text).toBe(legacy)
})

test('内置向导：资源入口保留草稿，默认联网和只读文件工具不继承来源权限', async () => {
  const { id: source } = await setup()
  const sourceState = await runWithApproval(source, true); expect(sourceState.toolGrants).toHaveLength(1)
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByRole('button', { name: '更多会话操作' }).click()
  await page.getByRole('button', { name: '让助手调整此会话' }).click()
  const ref = page.getByText('会话：工具验收实体 / 工具验收会话', { exact: true })
  await expect(ref).toBeVisible()
  const catalog = await load(), id = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const first = await load(id)
  expect(first.session!.settings.workspaceDirectory).toBeNull(); expect(first.toolGrants).toEqual([])
  const tools = new Map(first.tools.map(t => [t.name, t.issue]))
  expect(tools.get('web_fetch')).toBeNull(); expect(tools.get('web_search')).toContain('API Key')
  for (const name of ['read_file', 'list_directory', 'search_files']) expect(tools.get(name)).toContain('选择工作目录')
  for (const name of ['create_file', 'edit_file', 'run_command']) expect(tools.has(name)).toBe(false)
  const input = page.getByRole('textbox', { name: '输入消息' })
  await input.fill('先查公开网页，再读本地资料')
  const count = requests.length
  await page.getByRole('button', { name: '预设库', exact: true }).click()
  await page.getByRole('button', { name: '让助手使用预设：基础助手' }).click()
  await expect(ref).toBeVisible(); await expect(page.getByText('预设：基础助手', { exact: true })).toBeVisible()
  await expect(input).toHaveValue('先查公开网页，再读本地资料')
  await page.getByRole('button', { name: '移除草稿引用：预设：基础助手' }).click()
  expect(requests).toHaveLength(count); expect((await load(id)).session!.messages).toEqual([])
  toolNames = ['web_fetch']; toolArgs = () => ({ url: 'https://example.org/' }); responsePlan = ['tool', 'answer']
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const web = await waiting(id)
  const advertised = requests[count].tools!.map(t => t.function.name)
  expect(advertised).toContain('web_fetch')
  for (const name of ['web_search', 'read_file', 'list_directory', 'search_files', 'create_file', 'edit_file']) expect(advertised).not.toContain(name)
  expect(web.scope).toContain('example.org'); await command({ type: 'tool.approve', sessionId: id, runId: web.runId, callId: web.callId, approvalId: web.approval!.id, decision: 'deny' }); await finish(id, web.runId)
  await edit(id, { type: 'session.settings', settings: { ...first.session!.settings, workspaceDirectory: directory } })
  toolNames = ['read_file']; toolArgs = fileArgs; responsePlan = ['tool', 'answer']
  const read = await runWithApproval(id)
  expect(read.toolCalls.at(-1)).toMatchObject({ name: 'read_file', status: 'succeeded', result: expect.stringContaining('TOKEN_E2E_42') })
  expect(read.toolGrants).toEqual([])
})

test('配置向导：创建只读助手、拒绝与执行、作用范围和结果入口', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  await page.reload(); await openSidebarGuide()
  const guide = (await load()).sessions[0].id
  expect((await load(guide)).tools.map(t => t.name)).toContain('set_entity_instruction')
  const run = async (id: string, name: string, args: object) => {
    toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']
    await page.getByRole('textbox', { name: '输入消息' }).fill('请应用这项配置')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const call = await waiting(id)
    return { run: call.runId, call }
  }
  const approval = (id: string, call: Awaited<ReturnType<typeof waiting>>, allow: boolean) => command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: allow ? 'once' : 'deny' })
  const blueprint = { name: '小说审稿', preset: '基础助手', instructions: '指出前后矛盾，不改写原文。', capabilities: ['read_files'] }
  const first = await run(guide, 'create_chat_entity', blueprint)
  await approval(guide, first.call, false); await finish(guide, first.run)
  expect((await load()).entities.map(e => e.name)).toEqual(['ChatsuPi 向导'])
  const second = await run(guide, 'create_chat_entity', { ...blueprint, sceneId: null })
  expect(second.call.changePreview?.text).toContain('通用实体')
  expect(second.call.changePreview?.text).toContain('不创建单聊')
  await page.getByRole('button', { name: '应用本次修改' }).click()
  const catalog = await finish(guide, second.run), entity = catalog.entities.find(e => e.name === '小说审稿')!
  expect(entity.instances.map(i => i.name)).toContain('参考资料')
  expect(catalog.sessions.map(s => s.id)).toEqual([guide])
  expect(receipt(catalog)).toMatchObject({ status: 'applied', entityId: entity.id, instanceIds: entity.instances.map(i => i.instanceId) })
  expect(receipt(catalog)).not.toHaveProperty('sessionId')
  await page.getByRole('button', { name: '打开「小说审稿」' }).click()
  await page.getByRole('dialog', { name: '小说审稿 · 实体设置' }).getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '小说审稿', exact: true }).click()
  await page.getByRole('button', { name: '开始新会话' }).click()
  await expect(page.getByRole('heading', { name: '对话 1', exact: true })).toBeVisible()
  const target = (await load()).sessions.find(s => s.entityId === entity.id)!.id
  const sibling = await command({ type: 'session.create', entityId: entity.id, title: '另一段审稿' }); if (sibling.kind !== 'session') throw new Error('未建会话')
  const initial = await load(target)
  expect(initial.session!.settings.workspaceDirectory).toBeNull()
  expect(initial.toolGrants).toEqual([])
  expect(initial.tools.map(t => t.name)).toEqual(['read_file', 'list_directory', 'search_files'])
  await page.getByRole('button', { name: '更多会话操作' }).click()
  await page.getByRole('button', { name: '让助手调整此会话' }).click()
  const src = guide
  expect((await load()).sessions.filter(s => s.entityId === catalog.guideEntityId).map(s => s.id)).toEqual([guide])
  await expect(page.getByRole('combobox', { name: '调整目标', exact: true })).toHaveCount(0)
  await expect(page.getByText('会话：小说审稿 / 对话 1', { exact: true })).toBeVisible()
  toolNames = ['add_session_instruction']; toolArgs = () => ({ target, name: '阅读方式', text: '逐章点评' }); responsePlan = ['tool', 'answer']
  await page.getByRole('textbox', { name: '输入消息' }).fill('只在这里逐章点评')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const pending = await waiting(src), rule = { run: pending.runId, call: pending }
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain(target)
  await expect(page.getByRole('button', { name: '移除草稿引用' })).toHaveCount(0)
  await approval(src, rule.call, true); await finish(src, rule.run)
  const localRule = (await load(target)).session!.context.entries.find(e => 'name' in e && e.name === '阅读方式')!
  expect(JSON.parse(String(requests.at(-1)!.messages.findLast(m => m.role === 'tool')!.content))).toMatchObject({ status: 'applied', sessionId: target, entryId: localRule.id })
  const input = async (id: string) => page.evaluate(async id => { const { session } = await window.chatsupiChat.load(id); return window.chatsupiChat.previewInput({ type: 'send', text: '开始', sessionId: id, version: session!.version }) }, id)
  expect(JSON.stringify(await input(target))).toContain('逐章点评')
  expect(JSON.stringify(await input(sibling.id))).not.toContain('逐章点评')
  expect((await load()).entities.find(e => e.id === entity.id)).toEqual(entity)
  const attach = await run(src, 'attach_entity_capability', { kind: 'session', target, name: '剧情线索', capability: 'session_memory' })
  await approval(src, attach.call, true); await finish(src, attach.run)
  const books = (await load(target)).memoryBooks
  expect(books.map(b => b.name)).toEqual(['剧情线索'])
  expect(JSON.parse(String(requests.at(-1)!.messages.findLast(m => m.role === 'tool')!.content))).toMatchObject({ status: 'applied', sessionId: target, instanceId: books[0].instanceId })
  expect((await load(sibling.id)).memoryBooks).toEqual([])
})

test('配置向导：先创建角色再配置，首次单聊才按最新设定和默认人设展开开场白', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  await proposeSetting(guide.id, { name: '领航员', preset: '1v1 RP', instructions: '', capabilities: ['entity_memory', 'session_memory'] }, 'create_chat_entity')
  const created = await decideSetting(guide.id, true)
  const { entityId, instanceIds } = receipt(created)
  expect(created.entities.find(e => e.id === entityId)?.name).toBe('领航员')
  expect(created.sessions.map(s => s.id)).toEqual([guide.id])
  await proposeSetting(guide.id, { scope: 'entity', target: entityId, edits: [setField(['instances', instanceIds[0], 'config', 'opening'], '{{user}}，启航！')] })
  const configured = await decideSetting(guide.id, true)
  const persona = { id: randomUUID(), name: '阿洛', description: '船长' }
  await command({ type: 'global.save', config: { ...configured.global, personas: [persona], defaultUserPersonaId: persona.id } })
  const start = () => proposeSetting(guide.id, { scope: 'entity', target: entityId }, 'create_session')
  await start()
  const refused = await decideSetting(guide.id, false)
  expect(refused.sessions.map(s => s.id)).toEqual([guide.id])
  expect(refused.entities).toEqual(configured.entities)
  await start()
  const { sessionId } = receipt(await decideSetting(guide.id, true))
  const saved = await load(sessionId)
  expect(saved.session).toMatchObject({ entityId, settings: { userPersonaId: persona.id }, messages: [{ author: 'initial', text: '阿洛，启航！' }] })
  expect(saved.memoryBooks.map(book => book.scope).sort()).toEqual(['entity', 'session'])
})

test('配置向导：预设或目标已有文件工具时，不为重复装配请求审批', async () => {
  const { id, entity } = await setup()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const current = (await load(id)).currentEntity!
  const preset = await command({ type: 'preset.from-entity', entityId: entity.id, entityRevision: current.revision, name: '含文件工具的预设', description: '' })
  if (preset.kind !== 'preset') throw new Error('未创建预设')
  const cases = [
    { name: 'create_chat_entity', args: { name: '重复装配', preset: preset.id, instructions: '', capabilities: ['read_files'] } },
    ...[{ kind: 'entity', target: entity.id }, { kind: 'session', target: id }].map(target => ({
      name: 'attach_entity_capability', args: { ...target, name: '另一个文件工具', capability: 'read_files' },
    })),
  ]
  for (const { name, args } of cases) {
    const run = await proposeSetting(guide.id, args, name)
    const call = (await finish(guide.id, run)).toolCalls.at(-1)!
    expect(call).toMatchObject({ name, status: 'failed', result: expect.stringContaining('模块「文件工具」不允许重复装配') })
    expect(call.changePreview).toBeUndefined()
  }
  const after = await load(id)
  expect(after.currentEntity).toEqual(current)
  expect(after.entities.some(e => e.name === '重复装配')).toBe(false)
})

test('配置向导：会话目录区分类型，单聊快捷工具不把同名多人会话指向单聊', async () => {
  const { id, entity } = await setup()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const title = (await load(id)).session!.title
  const partner = await command({ type: 'entity.create', name: '另一位成员', presetId: null }); if (partner.kind !== 'entity') throw new Error('未建成员')
  const group = await command({ type: 'session.create', entityId: entity.id, title }); if (group.kind !== 'session') throw new Error('未建会话')
  await edit(group.id, { type: 'session.members', memberIds: [entity.id, partner.id], situation: '' })
  for (const mode of ['list', 'value']) {
    await proposeSetting(guide.id, { scope: 'catalog', path: ['session'], mode }, 'inspect_app_settings')
    const { content } = JSON.parse((await decideSetting(guide.id, true)).toolCalls.at(-1)!.result)
    expect(JSON.parse(content[0].text)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, name: title, kind: 'direct' }),
      expect.objectContaining({ id: group.id, name: title, kind: 'group' }),
    ]))
  }
  for (const [target, message] of [[title, '同名目标包含单聊和多人会话'], [group.id, '仅接受单聊']]) {
    const run = await proposeSetting(guide.id, { target, name: '回答要求', text: '简明回答。' }, 'add_session_instruction')
    expect((await finish(guide.id, run)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining(message) })
  }
  await proposeSetting(guide.id, { target: id, name: '回答要求', text: '简明回答。' }, 'add_session_instruction')
  await decideSetting(guide.id, true)
  expect((await load(id)).session!.context.entries).toContainEqual(expect.objectContaining({ name: '回答要求' }))
  expect((await load(group.id)).session!.context.entries).not.toContainEqual(expect.objectContaining({ name: '回答要求' }))
})

test('配置向导：按归属、标题和最近打开筛选会话，重名先选归属，授权只复用相同筛选', async () => {
  const { entity, id } = await setup()
  const guide = await command({ type: 'guide.open' })
  const peer = await command({ type: 'entity.create', name: entity.name, presetId: null })
  if (guide.kind !== 'session' || peer.kind !== 'entity') throw new Error('未创建向导或同名实体')
  const create = async (entityId: string, title: string) => {
    const result = await command({ type: 'session.create', entityId, title })
    if (result.kind !== 'session') throw new Error('未建单聊')
    return result.id
  }
  const first = await create(entity.id, '第三章 A'), second = await create(entity.id, '第三章 B')
  await create(entity.id, '第三章 未打开')
  const other = await create(peer.id, '第三章 同名实体')
  await command({ type: 'session.visit', sessionId: second })
  await edit(first, { type: 'message.insert', role: 'user', text: '不应出现在目录 7193' })
  const room = await command({ type: 'scene.create', name: '山房', memberIds: [entity.id, peer.id], background: '不应出现在目录的背景' })
  if (room.kind !== 'session') throw new Error('未建多人会话')
  await command({ type: 'session.rename', sessionId: room.id, title: '第三章 A' })
  for (const sessionId of [first, id, other, room.id]) await command({ type: 'session.visit', sessionId })
  const query = (sessionFilter: object) => proposeSetting(guide.id, { scope: 'catalog', path: ['session'], mode: 'list', sessionFilter }, 'inspect_app_settings')
  const filter = { title: '第三章', recent: 2, recentDays: 7 }
  const runId = await query({ entity: entity.name, ...filter })
  const choice = await waiting(guide.id)
  expect(choice.targetChoices?.map(item => item.id)).toEqual(expect.arrayContaining([entity.id, peer.id]))
  await command({ type: 'tool.approve', sessionId: guide.id, runId, callId: choice.callId, approvalId: choice.approval!.id, decision: 'once', targetChoice: entity.id })
  const call = await waiting(guide.id)
  for (const text of [entity.name, '第三章', '2', '7']) expect(call.scope).toContain(text)
  expect(call.approval!.options.some(o => o.range === 'all')).toBe(false)
  await command({ type: 'tool.approve', sessionId: guide.id, runId, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'resource' } })
  const result = receipt(await finish(guide.id, runId))
  expect(result).toEqual([first, second].map((id, index) => ({
    id, name: index ? '第三章 B' : '第三章 A', kind: 'direct', ownerName: entity.name, ownerId: entity.id, lastOpenedAt: expect.any(String),
  })))
  const same = await query({ ...filter, entity: entity.id })
  expect(receipt(await finish(guide.id, same))).toEqual(result)
  await query({ ...filter, entity: entity.id, recent: 1 })
  expect(receipt(await decideSetting(guide.id, true))).toEqual([result[0]])
  await query({ entity: peer.id, ...filter })
  expect(receipt(await decideSetting(guide.id, true))).toEqual([expect.objectContaining({ id: other })])
  await query({ scene: '山房', title: '章 a' })
  expect(receipt(await decideSetting(guide.id, true))).toEqual([{ id: room.id, name: '第三章 A', kind: 'group', ownerId: room.sceneId, ownerName: '山房' }])
  await query({ title: '第三章', recentDays: 1 })
  expect(receipt(await decideSetting(guide.id, true)).map((item: { id: string }) => item.id)).toEqual([room.id, other, first, second])
  expect(JSON.stringify(requests)).not.toContain('不应出现在目录')
})

for (const kind of ['entity', 'session'] as const) test(`配置向导：用创建结果的 ${kind} ID 给第五个同名实体装面板`, async () => {
  const name = '同名审稿助手'
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  for (let i = 0; i < 4; i++) {
    const e = await command({ type: 'entity.create', name, presetId: null }); if (e.kind !== 'entity') throw new Error('未建同名实体')
    await command({ type: 'session.create', entityId: e.id, title: '对话 1' })
  }
  const previous = (await load()).entities
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const lookup = await proposeSetting(guide.id, { topic: 'panel-schema' }, 'lookup_guide')
  const lookupCall = (await finish(guide.id, lookup)).toolCalls.find(c => c.runId === lookup)!
  expect(lookupCall.status).toBe('succeeded')
  const schema = JSON.parse(JSON.parse(lookupCall.result).content[0].text)
  responsePlan = ['tool', 'tool', 'tool', 'answer']; toolNames = ['create_chat_entity']; toolArgs = () => ({ name, instructions: '', capabilities: [] })
  await edit(guide.id, { type: 'send', text: `新建「${name}」，${kind === 'session' ? '开一段单聊并给这段单聊装配面板' : '给新实体装配面板后再开一段单聊'}。` })
  const create = await waiting(guide.id)
  const tool = requests[0].tools?.find(t => t.function.name === 'assemble_status_panel')?.function
  expect(tool?.description).toContain('draftId')
  expect(JSON.stringify(requests[0])).not.toContain('完整示例：')
  expect(JSON.stringify(requests[0])).not.toContain('# 让向导修改应用设置')
  expect(JSON.stringify(tool?.parameters)).toContain('panel-schema')
  const guidance = schema.properties.design.description
  expect(guidance).toContain('不继承 model')
  expect(guidance).toContain('省略 actions、contextRules、modelActions、replyChoices 或 css 会沿用当前值')
  expect(guidance).toContain('两种标记都必须提供非空 label')
  const design: unknown = JSON.parse(guidance.split('完整示例：')[1])
  toolArgs = toolName => {
    // 模拟模型只从刚收到的工具消息取 ID，不从应用状态推断目标。
    const result = requests.at(-1)?.messages.findLast(m => m.role === 'tool')?.content
    const ids = typeof result === 'string' ? JSON.parse(result.slice(result.lastIndexOf('\n') + 1)) : {}
    return toolName === 'create_session' ? { scope: 'entity', target: ids.entityId } : { kind, target: ids[`${kind}Id`], name: '审稿台', design }
  }
  const approve = (call: typeof create) => command({ type: 'tool.approve', sessionId: guide.id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  let pending = create
  const steps = kind === 'entity' ? ['assemble_status_panel', 'create_session'] : ['create_session', 'assemble_status_panel']
  for (const step of steps) {
    toolNames = [step]
    await approve(pending)
    pending = await waiting(guide.id)
    expect(pending.targetChoices).toBeUndefined()
    const before = await load(), entity = before.entities.find(e => e.name === name && !previous.some(old => old.id === e.id))!
    const sessions = before.sessions.filter(s => s.entityId === entity.id)
    if (step === 'create_session') {
      expect(sessions).toHaveLength(0)
      expect(pending.args).toMatchObject({ scope: 'entity', target: entity.id })
    } else {
      expect(entity.instances).toEqual([])
      expect(sessions).toHaveLength(kind === 'entity' ? 0 : 1)
      expect(pending.changePreview).toMatchObject({ kind: 'configuration', title: '装配「审稿台」' })
      expect(pending.args).toMatchObject({ kind, target: kind === 'entity' ? entity.id : sessions[0].id })
    }
  }
  await approve(pending)
  const done = await finish(guide.id, create.runId)
  const sessions = done.sessions.filter(s => s.id !== guide.id && !previous.some(old => old.id === s.entityId))
  expect(sessions).toHaveLength(1)
  const saved = await load(sessions[0].id)
  expect(saved.currentEntity!.instances.map(i => i.moduleId)).toContain('status-panel')
  expect(saved.statusPanel?.name).toBe('审稿台')
  for (const old of previous) expect(saved.entities.find(e => e.id === old.id)).toEqual(old)
})

test('配置向导：限定读取范围、过期提议不覆盖、本轮授权不能跨对象', async () => {
  const { id: target, entity } = await setup()
  await edit(target, { type: 'message.insert', role: 'user', text: '不共享的审稿片段 8412' })
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未建向导')
  const id = guide.id
  const generate = async () => { const result = await edit(id, { type: 'send', text: '处理指定目标' }); if (result.kind !== 'run') throw new Error('未启动运行'); return result.id }
  const approve = async (remember: false | true | 'run') => { const c = await waiting(id); await command({ type: 'tool.approve', sessionId: id, runId: c.runId, callId: c.callId, approvalId: c.approval!.id, decision: remember ? { duration: remember === 'run' ? 'run' : 'session', range: 'resource' } : 'once' }) }
  toolNames = ['inspect_configuration_target']; toolArgs = () => ({ kind: 'session', target }); responsePlan = ['tool', 'answer']
  const inspect = await generate(); await approve(true)
  const inspected = await finish(id, inspect)
  expect(inspected.toolCalls.at(-1)?.result).toContain('测试文件工具')
  expect(inspected.toolGrants).toHaveLength(1)
  expect(JSON.stringify(requests)).not.toContain('不共享的审稿片段 8412')
  expect(JSON.stringify(requests)).not.toContain(JSON.stringify(directory).slice(1, -1))
  toolNames = ['add_session_instruction']; toolArgs = () => ({ target, name: '过期提议', text: '不能覆盖' }); responsePlan = ['tool', 'answer']
  const stale = await generate(); await waiting(id)
  await edit(target, { type: 'message.insert', role: 'user', text: '用户继续编辑' })
  await approve(false)
  const refused = await finish(id, stale)
  expect(refused.toolCalls.at(-1)).toMatchObject({ status: 'failed' }); expect(refused.toolCalls.at(-1)?.result).toContain('会话已更新')
  expect(JSON.stringify((await load(target)).session!.context)).not.toContain('过期提议')
  const other = await command({ type: 'session.create', entityId: entity.id }); if (other.kind !== 'session') throw new Error('未建会话')
  toolNames = ['inspect_configuration_target']; toolArgs = () => ({ kind: 'session', target: other.id }); responsePlan = ['tool', 'answer']
  const readOther = await generate(), otherRead = await waiting(id)
  expect(otherRead.args).toMatchObject({ target: other.id }); expect(otherRead.approval).toBeDefined()
  await command({ type: 'tool.approve', sessionId: id, runId: readOther, callId: otherRead.callId, approvalId: otherRead.approval!.id, decision: 'deny' }); await finish(id, readOther)
  let index = 0
  toolNames = ['add_session_instruction']; toolArgs = () => ({ target: ++index < 3 ? target : other.id, name: `要求 ${index}`, text: '用短句点评' }); responsePlan = ['tool', 'tool', 'tool', 'answer']
  const authorized = await generate(); await approve('run')
  const switched = await waiting(id)
  expect(switched.args).toMatchObject({ target: other.id })
  await command({ type: 'tool.approve', sessionId: id, runId: authorized, callId: switched.callId, approvalId: switched.approval!.id, decision: 'deny' })
  const last = (await finish(id, authorized)).toolCalls.slice(-3)
  expect(last.slice(0, 2).map(c => c.authorization)).toMatchObject([{ source: 'granted', grant: { duration: 'run' } }, { source: 'reused', grant: { duration: 'run' } }]); expect(last[2].status).toBe('denied')
  expect(JSON.stringify((await load(other.id)).session!.context)).not.toContain('用短句点评')
})

test('内置向导：从查看模块状态的授权卡片长期放行所有单聊和实体，可跨向导单聊撤销', async () => {
  const { id: target, entity } = await setup()
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const guideEntity = (await load(guide.id)).currentEntity!
  await page.reload()
  await openSidebarGuide()

  const start = async (sessionId: string, name: string, args: object) => {
    toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']
    const result = await edit(sessionId, { type: 'send', text: '检查模块配置' })
    if (result.kind !== 'run') throw new Error('运行创建失败')
    return result.id
  }
  const inspect = (sessionId: string, kind: string, target: string) => start(sessionId, 'inspect_configuration_target', { kind, target })
  const record = async (id: string, run: string) => (await finish(id, run)).toolCalls.find(call => call.runId === run)
  const approvalButton = (name: string) => page.getByTestId('tool-call').getByRole('button', { name, exact: true })
  const allowAll = '跨会话允许查看所有单聊和实体的模块状态'
  const requestInChat = async (id: string, kind: string, target: string) => {
    planSetting({ kind, target }, 'inspect_configuration_target')
    await sendInChat('检查模块配置')
    return (await waiting(id)).runId
  }
  const once = await requestInChat(guide.id, 'session', target)
  await expect(approvalButton(allowAll)).toBeVisible()
  await approvalButton('允许这次调用').click()
  expect(await record(guide.id, once)).toMatchObject({ status: 'succeeded' })
  expect((await load(guide.id)).toolGrants).toEqual([])

  const approved = await requestInChat(guide.id, 'session', target)
  await approvalButton(allowAll).click()
  expect(await record(guide.id, approved)).toMatchObject({ status: 'succeeded' })
  expect((await load(guide.id)).toolGrants).toEqual([expect.objectContaining({ duration: 'entity', scope: '查看所有单聊和实体的模块状态' })])

  await app.close(); await launch()
  const anotherGuide = await command({ type: 'session.create', entityId: guideEntity.id, title: '另一段向导授权测试' })
  const otherEntity = await command({ type: 'entity.create', presetId: null, name: '批准后新建的实体' })
  if (anotherGuide.kind !== 'session' || otherEntity.kind !== 'entity') throw new Error('未创建测试对象')
  const other = (await load()).entities.find(e => e.id === otherEntity.id)!
  const independentTool = { ...guideEntity.instances.find(i => i.moduleId === 'configuration-tools')!, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...other, instances: [independentTool], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const otherSession = await command({ type: 'session.create', entityId: other.id, title: '独立配置工具测试' })
  if (otherSession.kind !== 'session') throw new Error('未创建目标单聊')

  const readEntity = await inspect(anotherGuide.id, 'entity', other.id)
  expect(await record(anotherGuide.id, readEntity)).toMatchObject({ status: 'succeeded', result: expect.stringContaining(other.name) })
  const readSession = await inspect(anotherGuide.id, 'session', otherSession.id)
  expect(await record(anotherGuide.id, readSession)).toMatchObject({ status: 'succeeded', result: expect.stringContaining('独立配置工具测试') })

  await page.reload(); await openSession(page, '另一段向导授权测试')
  const refuse = async (sessionId: string, runId: string) => {
    const call = await waiting(sessionId)
    expect(call.runId).toBe(runId)
    await command({ type: 'tool.approve', sessionId, runId, callId: call.callId, approvalId: call.approval!.id, decision: 'deny' })
    expect(await record(sessionId, runId)).toMatchObject({ status: 'denied' })
  }
  const preset = (await load()).presets[0]
  const readPreset = await requestInChat(anotherGuide.id, 'preset', preset.id)
  await expect(approvalButton('允许这次调用')).toBeVisible()
  await expect(approvalButton(allowAll)).toHaveCount(0)
  await refuse(anotherGuide.id, readPreset)
  const write = await start(anotherGuide.id, 'add_session_instruction', { target, name: '不能自动写入', text: '测试' })
  expect((await waiting(anotherGuide.id)).changePreview?.kind).toBe('configuration')
  await refuse(anotherGuide.id, write)

  const independent = await inspect(otherSession.id, 'entity', entity.id)
  const pending = await waiting(otherSession.id)
  await expect(command({ type: 'tool.approve', sessionId: otherSession.id, runId: independent, callId: pending.callId, approvalId: pending.approval!.id, decision: { duration: 'entity', range: 'all' } })).rejects.toThrow('不支持所选授权范围')
  await refuse(otherSession.id, independent)

  await openContextTools()
  const grant = page.getByRole('dialog', { name: '会话工具与记录', exact: true }).getByTestId('tool-grant').filter({ hasText: '跨会话' })
  await grant.getByRole('button', { name: /^撤销授权：/ }).click()
  await expect(grant).toHaveCount(0)
  const revoked = await inspect(guide.id, 'entity', other.id)
  await refuse(guide.id, revoked)
})

test('配置向导：不依赖会话修改实体，同名就地选择，再另存为预设', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const a = await command({ type: 'entity.create', name: '小说审稿', presetId: 'assistant' }), b = await command({ type: 'entity.create', name: '小说审稿', presetId: null })
  if (a.kind !== 'entity' || b.kind !== 'entity') throw new Error('未建实体')
  await page.reload()
  await page.getByRole('button', { name: '小说审稿', exact: true }).first().hover()
  await page.getByRole('button', { name: '实体操作：小说审稿' }).first().click()
  await page.getByRole('menuitem', { name: '让助手调整此实体' }).click()
  await expect(page.getByText('实体：小说审稿', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '移除草稿引用' }).click()
  toolNames = ['set_entity_instruction']; toolArgs = () => ({ target: '小说审稿', text: '逐章点评，不改写。' }); responsePlan = ['tool', 'answer']
  await page.getByRole('textbox', { name: '输入消息' }).fill('把小说审稿的默认回答方式改成逐章点评')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const id = (await load()).sessions[0].id, first = await waiting(id)
  expect(JSON.stringify(requests[0].messages)).not.toContain(a.id)
  const choices = page.getByRole('group', { name: '选择本次操作的对象' })
  await choices.getByRole('button', { name: /小说审稿.*回答规则/ }).click()
  await expect(page.getByText('修改「小说审稿」的默认回答规则', { exact: true })).toBeVisible()
  expect((await load()).entities.find(e => e.id === a.id)!.instances[0].config.text).not.toContain('逐章点评')
  await page.getByRole('button', { name: '应用本次修改' }).click(); await finish(id, first.runId)
  const state = await load(), entity = state.entities.find(e => e.id === a.id)!
  expect(entity.instances[0].config.text).toBe('逐章点评，不改写。'); expect(state.entities.find(e => e.id === b.id)!.instances).toEqual([])
  expect(state.sessions.filter(s => s.entityId === a.id || s.entityId === b.id)).toEqual([])
  toolNames = ['save_entity_as_preset']; toolArgs = () => ({ target: a.id, name: '逐章编辑' }); responsePlan = ['tool', 'answer']
  await sendInChat('把刚才修改的实体另存为预设「逐章编辑」')
  const save = await waiting(id)
  await page.getByRole('button', { name: '应用本次修改' }).click(); await finish(id, save.runId)
  const preset = (await load()).presets.find(p => p.name === '逐章编辑')!
  expect(preset.modules[0].config.text).toBe('逐章点评，不改写。'); expect(preset.modules[0].templateId).not.toBe(entity.instances[0].instanceId)
  await page.getByRole('button', { name: '打开「逐章编辑」' }).click()
  await expect(page.getByRole('dialog')).toContainText('逐章编辑')
})

async function setupDrawing(id: string, edits: boolean) {
  const initial = await load(id), artist = initial.currentEntity!
  generatedPng = await readFile('apps/desktop/src/renderer/public/app-icon.png')
  const preset = { id: randomUUID(), name: '测试画室', service: 'compatible' as const, baseUrl: endpoint, model: 'image-test', edits }
  await command({ type: 'global.save', config: { ...initial.global, imagePresets: [preset], chatPreferences: { ...initial.global.chatPreferences, autoSessionTitle: false } } })
  const illustration = initial.modules.find(m => m.moduleId === 'illustration')!
  const instanceId = randomUUID()
  await command({ type: 'entity.save', ...artist, confirmedRemovedIds: [], confirmedSessionIds: [], instances: [...artist.instances, {
    instanceId, moduleId: illustration.moduleId, configVersion: illustration.configVersion, name: illustration.name,
    enabled: true, config: { ...illustration.defaultConfig, presetId: preset.id },
  }] })
  await edit(id, { type: 'module.include', instanceId })
}

test('配置工具：直接预览并保存插画，关闭工具历史后仍能跨轮引用', async () => {
  const { entity } = await setup(), opened = await command({ type: 'guide.open' })
  if (opened.kind !== 'session') throw new Error('未打开向导')
  const id = opened.id
  await setupDrawing(id, false)
  await page.reload(); await openSidebarGuide()
  const before = (await load()).entities.find(e => e.id === entity.id)!
  const imageEdit = (resourceId: string) => ({ scope: 'entity', target: entity.id,
    edits: [{ op: 'image', path: ['imageLibrary'], value: '情绪插画', resourceId }] })
  const prefix = '本会话可用于配置图片预览的资源：'
  let resourceId = ''
  toolNames = ['generate_image']; responsePlan = ['tool', 'tool', 'tool', 'answer']
  toolArgs = name => {
    if (name === 'generate_image') return { scene: '初始情绪图' }
    const output = requests.at(-1)!.messages.find(m => m.role === 'tool' && String(m.content).includes(prefix))?.content
    const json = String(output).split(prefix)[1]?.split('\n')[0]
    resourceId = json ? (JSON.parse(json) as { id: string }[])[0].id : ''
    return imageEdit(resourceId)
  }
  await sendInChat('画一张初始情绪图，把它加入实体素材库，命名为情绪插画')
  const { runId } = await waiting(id)
  toolNames = ['update_app_settings']
  await drawingApproval().allow.click()
  const approval = page.getByTestId('tool-call').filter({ has: page.getByRole('button', { name: '应用本次修改' }) })
  const preview = async () => {
    const image = approval.getByAltText('实体素材预览')
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(approval).toContainText('情绪插画')
    await expect(page.getByRole('group', { name: '等待选择配置图片' })).toHaveCount(0)
    const call = (await load(id)).toolCalls.find(c => c.name === 'update_app_settings' && c.status === 'awaiting')!
    if (call.changePreview?.kind !== 'configuration' || !call.changePreview.image) throw new Error('未直接预览插画')
    expect((await load()).entities.find(e => e.id === entity.id)).toEqual(before)
    return call.changePreview.image.id
  }
  const assetId = await preview()
  await approval.getByRole('button', { name: '拒绝调用' }).click()
  expect(await preview()).toBe(assetId)
  await approval.getByRole('button', { name: '应用本次修改' }).click()
  const done = await finish(id, runId)
  expect(done.toolCalls.find(c => c.name === 'generate_image')?.result).not.toContain('本会话可用作绘图参考图：')
  expect(done.toolCalls.filter(c => c.name === 'update_app_settings').map(c => c.status)).toEqual(['denied', 'succeeded'])
  expect(done.entities.find(e => e.id === entity.id)?.imageLibrary).toEqual([{ id: assetId, name: '情绪插画', uses: ['visual'] }])
  expect(done.illustrations?.at(-1)?.id).toBe(assetId)
  expect(resourceId).not.toBe(assetId)
  expect(JSON.stringify(requests)).not.toContain(assetId)

  await edit(id, { type: 'session.settings', settings: { ...done.session!.settings, toolHistoryMode: 'none' } })
  await proposeSetting(id, { target: entity.id, imageField: 'avatar', resourceId }, 'update_entity_profile')
  const reuse = await waiting(id)
  expect(reuse.changePreview).toMatchObject({ image: { id: assetId } })
  await decideSetting(id, false)
  for (const ref of [randomUUID(), assetId]) {
    const stale = await proposeSetting(id, imageEdit(ref))
    const refused = (await finish(id, stale)).toolCalls.at(-1)
    expect(refused).toMatchObject({ status: 'failed', result: expect.stringContaining('本会话') })
    expect(refused?.imageRequest).toBeUndefined(); expect(refused?.changePreview).toBeUndefined()
  }
  expect((await load()).entities.find(e => e.id === entity.id)?.imageLibrary).toEqual([{ id: assetId, name: '情绪插画', uses: ['visual'] }])
})

test('视觉模型收到绘图工具的成图预览，后续请求跟随工具历史开关', async () => {
  const { id } = await setup(null)
  await enableImageInput(id)
  await setupDrawing(id, false)
  generatedPng = Buffer.from(await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(
    Buffer.alloc(1200 * 600 * 4, 255), { width: 1200, height: 600 }).toPNG().toString('base64')), 'base64')
  await page.reload(); await openSession(page, '工具验收会话')
  const { runId } = await requestDrawingInChat(id, '画一张雪景，检查画面比例')
  const approval = drawingApproval()
  await expect(approval.card).toContainText('聊天模型会收到成图预览')
  await approval.allow.click()
  const done = await finish(id, runId)
  const result = done.toolGroups[0].messages.find(m => m.role === 'toolResult')!
  const image = result.content.find(part => part.type === 'image')
  if (!image) throw new Error('工具结果缺少成图预览')
  expect(image.mimeType).toBe('image/png')
  const bytes = Buffer.from(image.data, 'base64')
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([768, 384])
  const original = await readFile(join(profile, 'data', 'assets', 'images', `${done.illustrations![0].id}.png`))
  expect([original.readUInt32BE(16), original.readUInt32BE(20)]).toEqual([1200, 600])
  const images = (index: number) => requests[index].messages.flatMap(({ content }) => Array.isArray(content)
    ? content.flatMap(part => part.type === 'image_url' ? [part.image_url.url] : []) : [])
  const url = `data:image/png;base64,${image.data}`
  const tool = page.getByTestId('tool-call').filter({ hasText: '生成插画' })
  await tool.locator('summary').first().click()
  await expect(tool.getByAltText('工具结果图片 1')).toHaveAttribute('src', url)
  expect(images(0)).toEqual([])
  expect(images(1)).toEqual([url])
  expect(JSON.stringify(requests[1])).not.toContain(done.illustrations![0].id)
  const preview = await page.evaluate(q => window.chatsupiChat.previewInput(q), { type: 'generate' as const, sessionId: id, version: done.session!.version })
  expect(preview.ok).toBe(true)
  expect(JSON.stringify(preview)).not.toContain(image.data)
  const followUp = async () => {
    responsePlan = ['answer']
    const run = await edit(id, { type: 'send', text: '再看一下刚才的图' })
    if (run.kind !== 'run') throw new Error('未启动追问')
    return finish(id, run.id)
  }
  const next = await followUp()
  expect(images(2)).toEqual([url])
  const { global } = next
  await command({ type: 'global.save', config: { ...global, models: global.models.map(m => m.id === next.session!.settings.modelProfileId
    ? { ...m, capabilities: { imageInput: false } } : m) } })
  await expect(followUp()).rejects.toThrow('工具历史')
  await edit(id, { type: 'session.settings', settings: { ...next.session!.settings, toolHistoryMode: 'none' } })
  await followUp()
  expect(images(3)).toEqual([])
})

const drawingAutoScope = '本会话自动绘图'

for (const auto of [false, true]) test(`同一轮内生成的插画用作下一批绘图参考图：${auto ? '开启自动绘图后无需再确认，换绘图模型或会话须重审' : '未开启自动绘图时仍需确认本次绘图'}`, async () => {
  const { id, entity } = await setup(null)
  await setupDrawing(id, true)
  await page.reload(); await openSession(page, '工具验收会话')
  const referencePrefix = '本会话可用作绘图参考图：'
  const nextScene = '沿用小屋，把天气换成雪天'
  toolNames = ['generate_image']; responsePlan = ['tool', 'tool', 'answer']
  toolArgs = () => {
    const result = requests.at(-1)?.messages.find(m => m.role === 'tool')
    if (!result) return { scene: '海边小屋' }
    const lines = String(result.content).split('\n')
    const refLine = lines.find(line => line.startsWith(referencePrefix))?.slice(referencePrefix.length)
    const resourceId = refLine && (JSON.parse(refLine) as { resourceId: string }[])[0]?.resourceId
    return { scene: nextScene, params: { quality: 'high', output_format: 'png' }, references: resourceId ? [resourceId] : [] }
  }
  await sendInChat('先画海边小屋，再用出图作参考画下雪的版本')
  const first = await waiting(id), runId = first.runId
  const parameters = requests[0].tools?.find(t => t.function.name === 'generate_image')?.function.parameters
  expect(parameters).toHaveProperty('properties.params.properties.quality.enum', expect.arrayContaining(['high']))
  expect(parameters).toHaveProperty('properties.params.properties.background.description', expect.stringContaining('output_format=png'))
  const approval = drawingApproval()
  if (auto) {
    const autoOption = first.approval!.options.find(o => o.duration === 'session' && o.range === 'all')!
    expect(autoOption).toMatchObject({ label: drawingAutoScope, notice: expect.stringContaining('选用的会话插画') })
    await expect(approval.mode).toHaveValue('once'); await expect(approval.allow).toBeVisible()
    await expect(approval.card.getByRole('checkbox')).toHaveCount(0)
    await approval.mode.selectOption({ label: '本会话记住相同绘图请求' }); await expect(approval.remember).toBeVisible()
    await approval.mode.selectOption({ label: drawingAutoScope })
    await approval.enable.scrollIntoViewIfNeeded()
    await expect(approval.mode).toBeInViewport()
    await expect(approval.card.getByText(autoOption.notice!, { exact: true })).toBeInViewport()
    await captureWindow(app, test.info().outputPath('drawing-auto-approval.png'))
    await approval.enable.click()
  } else {
    await command({ type: 'tool.approve', sessionId: id, runId, callId: first.callId, approvalId: first.approval!.id, decision: 'once' })
    await expect.poll(async () => (await load(id)).toolCalls.find(c => c.runId === runId && c.callId !== first.callId)?.scope).toContain('参考图：本轮插画 1')
    const next = await waiting(id)
    expect(next.runId).toBe(runId)
    expect(imageEdits).toHaveLength(0)
    const edited = { type: 'tool.approve' as const, sessionId: id, runId, callId: next.callId, approvalId: next.approval!.id, textEdits: { '提示词': '小屋的雪景' } }
    await expect(command({ ...edited, decision: { duration: 'session', range: 'all' } })).rejects.toThrow('只允许单次修改')
    await expect(command({ ...edited, decision: 'once', textEdits: { '替换字段': '不应生效' } })).rejects.toThrow('只允许单次修改')
    await command({ ...edited, decision: 'once' })
  }
  const saved = await finish(id, runId)
  const toolResult = requests[1].messages.find(m => m.role === 'tool')?.content
  expect(String(toolResult)).toContain(referencePrefix)
  expect(saved.toolCalls.filter(c => c.runId === runId).map(c => c.status)).toEqual(['succeeded', 'succeeded'])
  const [original, edited] = saved.illustrations!
  expect(original).toMatchObject({ runId, prompt: '海边小屋', references: [] })
  expect(edited).toMatchObject({ runId, references: [original.id], prompt: auto ? nextScene : '小屋的雪景' })
  expect(imageEdits).toHaveLength(1)
  const stored = await readFile(join(profile, 'data', 'assets', 'images', `${original.id}.png`))
  expect(imageEdits[0].includes(stored)).toBe(true)
  expect(imageEdits[0].includes(Buffer.from(edited.prompt))).toBe(true)
  expect(imageEdits[0].includes(Buffer.from('name="quality"\r\n\r\nhigh\r\n'))).toBe(true)
  expect(imageEdits[0].includes(Buffer.from('name="output_format"\r\n\r\npng\r\n'))).toBe(true)
  expect(String(toolResult)).not.toContain(original.id)
  expect(JSON.stringify(requests[1])).not.toMatch(/image_url|data:image/u)

  if (auto) {
    expect(saved.toolGrants.map(g => g.scope)).toEqual([expect.stringContaining(drawingAutoScope)])
    const other = await command({ type: 'session.create', entityId: entity.id, title: '独立画室' })
    if (other.kind !== 'session') throw new Error('未创建会话')
    const drawElsewhere = await requestDrawing(other.id, '海边小屋')
    const pending = await waiting(other.id)
    expect(pending.runId).toBe(drawElsewhere); expect((await load(other.id)).toolGrants).toEqual([])
    await denyDrawing(other.id, pending)

    const { global } = await load(id)
    await command({ type: 'global.save', config: { ...global, imagePresets: global.imagePresets!.map(p => p.service === 'compatible' ? { ...p, model: 'another-image-model' } : p) } })
    const switchedCall = await requestDrawingInChat(id, '海边小屋')
    expect(switchedCall.scope).toContain('another-image-model')
    await expect(approval.mode).toHaveValue('once')
    await denyDrawing(id, switchedCall)
  }
})

function planDrawing(scene: string, references: string[]) {
  toolNames = ['generate_image']; responsePlan = ['tool', 'answer']
  toolArgs = () => ({ scene, ...(references.length ? { references } : {}) })
}
async function requestDrawingInChat(sessionId: string, scene: string, references: string[] = []) {
  planDrawing(scene, references)
  await sendInChat(scene)
  return waiting(sessionId)
}
async function requestDrawing(sessionId: string, scene: string, references: string[] = [], operation: Record<string, unknown> = { type: 'send', text: scene }) {
  planDrawing(scene, references)
  const run = await edit(sessionId, operation)
  if (run.kind !== 'run') throw new Error('未启动绘图')
  return run.id
}
async function denyDrawing(sessionId: string, { runId, callId, approval }: Awaited<ReturnType<typeof waiting>>) {
  await command({ type: 'tool.approve', sessionId, runId, callId, approvalId: approval!.id, decision: 'deny' })
  expect((await finish(sessionId, runId)).toolCalls.find(c => c.callId === callId)?.status).toBe('denied')
}
function drawingApproval() {
  const card = page.getByRole('group', { name: /生成插画/ })
  return {
    card, allow: card.getByRole('button', { name: '允许这次绘图', exact: true }), remember: card.getByRole('button', { name: '按所选范围允许' }), enable: card.getByRole('button', { name: '开启自动绘图', exact: true }),
    deny: card.getByRole('button', { name: '拒绝调用', exact: true }),
    mode: card.getByRole('combobox', { name: '授权范围' }),
  }
}

function darkBackground() {
  return page.evaluate(async () => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#1f2e40'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
}

test('历史回复的柔晕越过消息边缘，窄窗展开思考和工具不产生横向滚动', async () => {
  const { id } = await setup(null)
  const { global } = await load(id), background = await darkBackground()
  await command({ type: 'global.save', config: { ...global, appearance: { background, backgroundWash: 0 } } })
  toolThinking = '先核实手边的资料。'
  answerText = '风停了一拍。她合上笔记，把手里的地图摊在长椅上。'.repeat(3)
  await edit(id, { type: 'send', text: '查看资料' })
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'deny' })
  await finish(id, call.runId)
  // 把含工具记录的回复推入延迟渲染区，末条保留同样宽的正文。
  for (const text of ['继续', '然后呢？', answerText]) await edit(id, { type: 'message.insert', role: 'assistant', text })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
  await page.reload(); await openSession(page, '工具验收会话')
  await expect(page.locator('.workspace')).toHaveAttribute('data-bg-tone', 'dark')
  const row = page.locator('.message-card.from-assistant').first()
  const toggle = row.getByRole('button', { name: /思考 ×1.*已拒绝/ })
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const body = row.locator('.message-text')
  await body.scrollIntoViewIfNeeded()
  await expect(body).toBeInViewport({ ratio: 1 })
  await captureWindow(app, test.info().outputPath('history-scrim.png'))
  // 两端都在消息框外。只检查伪元素的样式无法发现父元素裁剪。
  const strip = await body.evaluate(el => {
    const { left, top, height } = el.getBoundingClientRect()
    return { x: Math.round(left) - 30, y: Math.round(top + height / 2), width: 22, height: 2 }
  })
  const contrast = await app.evaluate(async ({ BrowserWindow }, strip) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(strip, { stayHidden: true })
    const pixels = image.toBitmap()
    const brightness = (i: number) => pixels[i] + pixels[i + 1] + pixels[i + 2]
    return brightness(0) - brightness(pixels.length - 4)
  }, strip)
  expect(contrast, '纯色暗图上，消息左侧应向正文逐渐变暗').toBeGreaterThan(10)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(480, 720))
  await toggle.scrollIntoViewIfNeeded()
  await toggle.press('Enter')
  await row.getByRole('button', { name: '思考内容' }).press('Space')
  await row.locator('.tool-heading').press('Enter')
  await expect(row.getByText('调用参数', { exact: true })).toBeVisible()
  await row.getByText(toolThinking).scrollIntoViewIfNeeded()
  await expect(row.getByText(toolThinking)).toBeInViewport()
  await captureWindow(app, test.info().outputPath('history-scrim-narrow.png'))
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

async function setupReplyMedia(automatic = false) {
  const { id } = await setup(null)
  await setupDrawing(id, false)
  const { currentEntity, global, modules } = await load(id)
  const presetId = randomUUID(), voiceId = randomUUID(), instanceId = randomUUID()
  const speech = modules.find(m => m.moduleId === 'character-speech')!
  const background = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#f4ddcf'; ctx.fillRect(0, 0, 300, 150)
    ctx.fillStyle = '#a47073'; ctx.fillRect(100, 0, 35, 150)
    return window.chatsupiImages.importImage(Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0)))
  })
  await command({ type: 'global.save', config: { ...global, appearance: { theme: 'light', background },
    speechPresets: [{ id: presetId, name: '配音', provider: 'compatible', baseUrl: endpoint, model: 'tts' }],
    voiceLibrary: [{ id: voiceId, name: '旁白', note: '', transcript: '', reference: null, remote: { provider: 'compatible', baseUrl: endpoint, voiceId: 'voice' } }],
  } })
  await command({ type: 'entity.save', ...currentEntity!, confirmedRemovedIds: [], confirmedSessionIds: [], replyDisplayMode: 'body-first',
    instances: [...currentEntity!.instances, { instanceId, name: speech.name, moduleId: speech.moduleId, configVersion: speech.configVersion,
      enabled: true, config: { ...speech.defaultConfig, presetId, voiceId } }] })
  await edit(id, { type: 'module.include', instanceId })
  if (automatic) {
    const session = (await load(id)).session!
    await edit(id, { type: 'session.settings', settings: { ...session.settings, speech: { instanceId, presetId, baseUrl: endpoint, provider: 'compatible', mode: 'generate' } } })
  }
  await page.reload(); await openSession(page, '工具验收会话')
  const complete = new Map<string, (result?: 'fail') => void>()
  mediaGate = kind => new Promise(resolve => complete.set(kind, resolve))
  return { id, complete }
}

test('正文优先把手动绘图和配音放在一起，取消配音不停止绘图，绘图失败留在外面', async () => {
  const { complete } = await setupReplyMedia()
  answerText = '她把录音机放在木栏上，等到水面的回声慢慢散去。\n\n「你听，刚才那声是船靠岸了。」'
  responsePlan = ['answer']; await sendInChat('在码头遇到了什么？')
  const row = page.getByTestId('chat-message').filter({ hasText: '她把录音机' })
  const menu = row.getByRole('button', { name: '消息操作', exact: true })
  await expect(menu).toBeEnabled()
  await expect(row.locator('.activity-toggle')).toHaveCount(0)
  await menu.press('Enter'); await page.getByRole('button', { name: '画一张', exact: true }).click()
  const draw = page.getByRole('dialog', { name: '画一张' })
  await draw.getByRole('textbox', { name: '画面描述', exact: true }).fill('雾中的码头')
  await draw.getByRole('button', { name: '生成插画' }).click()
  await expect.poll(() => complete.has('image')).toBe(true)
  const drawing = row.getByRole('button', { name: /正在生成插画/ })
  await drawing.press('Space')
  await expect(row.getByRole('button', { name: '停止等待' })).toBeEnabled()
  await expect(row.locator('.picture-details')).toBeVisible()
  await drawing.press('Enter')
  const speech = page.getByRole('dialog', { name: '生成语音', exact: true })
  async function speak() {
    complete.delete('speech')
    await menu.press('Enter'); await page.getByRole('button', { name: '生成语音', exact: true }).click()
    await speech.getByLabel('待朗读的台词').fill('你听，刚才那声是船靠岸了。')
    await speech.getByRole('button', { name: '生成语音', exact: true }).click()
    await expect.poll(() => complete.has('speech')).toBe(true)
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(480, 720))
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(480)
  await speak()
  const progress = row.getByRole('button', { name: /正在生成插画/ })
  await expect(progress).toContainText('合成角色语音')
  await expect(row.locator('.activity-toggle')).toHaveCount(1)
  await progress.press('Enter')
  await expect(row.getByText(/手动配音/)).toBeVisible()
  await expect(row.getByRole('button', { name: '停止等待' })).toBeEnabled()
  await expect(row.getByText(/只停止本机等待/).filter({ visible: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('manual-jobs.png'))
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await row.getByRole('button', { name: '取消生成语音' }).press('Space')
  await expect(progress).toHaveAttribute('aria-expanded', 'true')
  await expect(progress).not.toContainText('合成角色语音')
  await progress.press('Enter'); complete.get('speech')!()
  generatedPng = undefined; complete.get('image')!()
  await expect(row.getByRole('alert')).toContainText('今日绘图额度已耗尽')
  await expect(row.getByTestId('generation-status')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('manual-failure.png'))
  await row.getByRole('button', { name: '移除任务' }).click()
  await expect(row.getByRole('alert')).toHaveCount(0)
  await expect(row.locator('audio')).toHaveCount(0)
  await speak(); complete.get('speech')!('fail')
  await expect(row.getByRole('alert')).toContainText(/手动配音失败.*音色不可用/)
  await row.getByRole('button', { name: '修改后重试' }).press('Enter')
  await expect(speech.getByLabel('待朗读的台词')).toBeEditable()
  await expect(speech.getByText(/重复计费/)).toHaveCount(0)
  await expect(speech.getByRole('button', { name: '生成语音', exact: true })).toBeInViewport()
  expect(requests).toHaveLength(1)
})

test('正文优先将自动配音和手动绘图标到原版，可切回原版控制任务', async () => {
  const { complete } = await setupReplyMedia(true)
  responsePlan = ['answer', 'answer']; answerText = '她说：「看那盏灯。」'
  await sendInChat('到了吗？'); await expect.poll(() => complete.has('speech')).toBe(true)
  const row = page.getByTestId('chat-message').and(page.locator('.from-assistant')).last()
  const progress = row.getByRole('button', { name: /合成角色语音/ })
  await progress.press('Enter'); await expect(row.getByText(/自动配音/)).toBeVisible()
  await row.getByRole('button', { name: '消息操作', exact: true }).press('Enter')
  await page.getByRole('button', { name: '画一张', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '画一张' })
  await dialog.getByRole('textbox', { name: '画面描述', exact: true }).fill('远处的灯塔')
  await dialog.getByRole('button', { name: '生成插画' }).click()
  await expect.poll(() => complete.has('image')).toBe(true)
  await expect(progress).toContainText('正在生成插画')
  answerText = '岸上已经熄灯了。'
  await row.getByRole('button', { name: '重新生成', exact: true }).press('Enter')
  await expect(row.getByText(answerText)).toBeVisible()
  const old = row.getByRole('region', { name: '其他回复版本的任务' })
  await expect(old).toContainText('其他回复版本 · 第 1 版')
  await expect(old.getByRole('button', { name: '取消生成语音' })).toBeEnabled()
  await expect(old.getByRole('button', { name: '停止等待' })).toBeEnabled()
  await expect(row.locator('.activity-toggle')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('other-jobs.png'))
  await old.getByRole('button', { name: '查看第 1 版' }).press('Enter')
  await expect(progress).toHaveAttribute('aria-expanded', 'false')
  await progress.press('Enter'); await row.getByRole('button', { name: '停止等待' }).press('Space')
  await expect(progress).not.toContainText('生成插画')
  await progress.press('Enter')
  complete.get('image')!(); complete.get('speech')!()
  await expect(row.getByRole('button', { name: '播放语音' })).toBeVisible()
  await expect(row.getByRole('button', { name: /本轮详情/ })).toHaveCount(0)
  const script = row.getByRole('button', { name: '本次朗读的台词' })
  await expect(script).toHaveAttribute('aria-expanded', 'false')
  await script.press('Space')
  await expect(row.getByRole('button', { name: '下载语音' })).toBeVisible()
  await expect(row.getByRole('button', { name: /查看大图/ })).toHaveCount(0)
  await row.getByRole('button', { name: '下一个回复版本' }).press('Enter')
  await expect(row.getByText(answerText)).toBeVisible()
  await expect(row.locator('audio')).toHaveCount(0)
})

test('正文优先手动插画的缩略图不增加参数的展开层级', async () => {
  const { complete } = await setupReplyMedia()
  responsePlan = ['answer']; await sendInChat('说说你看到了什么')
  const row = page.getByTestId('chat-message').and(page.locator('.from-assistant')).last()
  await row.getByRole('button', { name: '消息操作', exact: true }).press('Enter')
  await page.getByRole('button', { name: '画一张', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '画一张' })
  await dialog.getByRole('textbox', { name: '画面描述', exact: true }).fill('海边的灯塔')
  await dialog.getByRole('button', { name: '生成插画' }).click()
  await expect.poll(() => complete.has('image')).toBe(true)
  complete.get('image')!()
  await expect(row.getByRole('button', { name: /查看大图/ })).toBeVisible()
  await row.getByRole('button', { name: '手动绘图参数' }).press('Enter')
  await expect(row.getByText('海边的灯塔', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: /本轮详情/ })).toHaveCount(0)
})

test('正文优先单次绘图工具从执行到续答都能直接查看，新增绘图参数后保留调用展开状态', async () => {
  const { id, complete } = await setupReplyMedia()
  holdAfterTool = true
  await requestDrawingInChat(id, '画一座灯塔')
  const row = page.locator('.message-card.from-assistant').last()
  await drawingApproval().allow.click()
  await expect.poll(() => complete.has('image')).toBe(true)
  const progress = row.getByRole('button', { name: /正在生成插画/ })
  await progress.press('Enter')
  await expect(row.getByText('请求绘图服务', { exact: true })).toBeVisible()
  const params = row.getByText('调用参数', { exact: true })
  await expect(params).toBeVisible()
  await expect(row.locator('summary:visible').filter({ hasText: '生成插画' })).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('drawing-active.png'))
  complete.get('image')!()
  await expect.poll(() => !!releaseModelResponse).toBe(true)
  await expect(row.getByRole('button', { name: /等待模型继续回答/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(row.getByRole('button', { name: /查看大图/ })).toBeVisible()
  await expect(params).toBeVisible()
  releaseModelResponse!()
  await expect(row.getByRole('button', { name: '本轮详情' })).toHaveAttribute('aria-expanded', 'true')
  await expect(params).toBeVisible()
  await expect(row.getByRole('button', { name: '角色绘图参数' })).toHaveAttribute('aria-expanded', 'false')
})

test('正文优先把并行绘图和语音合成放在一个进度入口，按完成顺序更新', async () => {
  const { id, complete } = await setupReplyMedia()
  toolNames = ['generate_image', 'generate_speech']; batchSize = 2; holdAfterTool = true
  toolThinking = '一起准备图片和语音。\n\n'.repeat(20); toolText = '窗外的光落在画纸上，画桌旁放着一台小小的录音机。'
  toolArgs = name => name === 'generate_image' ? { scene: '窗边的画桌' } : { text: '听听这段录音。' }
  answerText = '图和录音都在这儿。'
  await sendInChat('画一张窗边的画桌，再发段语音。')
  await drawingApproval().allow.click()
  await expect(page.getByText(/已批准，等待同批请求/)).toBeVisible()
  await page.getByRole('group', { name: /需要你授权执行：合成角色语音/ }).getByRole('button', { name: '允许这次调用' }).click()
  await expect.poll(() => complete.size).toBe(2)
  const row = page.locator('.message-card.from-assistant').last()
  const progress = row.getByRole('button', { name: /正在生成插画/ })
  await expect(progress).toContainText('合成角色语音')
  await expect(row.getByText(toolText)).toBeVisible()
  await expect(row.locator('.activity-toggle:visible')).toHaveCount(1)
  await captureWindow(app, test.info().outputPath('parallel-media.png'))
  const config = (await load(id)).global
  await command({ type: 'global.save', config: { ...config, appearance: { theme: 'dark', background: null } } })
  await page.reload(); await openSession(page, '工具验收会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 680))
  await expect(page.locator('.workspace-body')).toHaveAttribute('data-theme', 'dark')
  await progress.press('Enter')
  await expect(row.getByTestId('tool-call').filter({ visible: true })).toHaveCount(2)
  await expect(row.getByText('请求绘图服务')).toBeVisible()
  await expect(row.getByText('执行中', { exact: true })).toBeVisible()
  expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('parallel-media-expanded.png'))
  const thinking = row.getByRole('button', { name: '思考内容' }), text = row.locator('.thinking-text')
  await thinking.press('Enter'); await text.press('End')
  await expect.poll(() => text.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await thinking.press('Space')
  complete.get('speech')!()
  await expect(row.getByRole('button', { name: '播放语音' })).toBeVisible()
  await expect(progress).not.toContainText('合成角色语音')
  await expect(progress).toHaveAttribute('aria-expanded', 'true')
  await progress.press('Space')
  await expect(row.getByTestId('tool-call')).toHaveCount(0)
  complete.get('image')!()
  await expect.poll(() => !!releaseModelResponse).toBe(true)
  await expect(row.getByRole('button', { name: /等待模型继续回答/ })).toBeVisible()
  await expect(row.getByRole('button', { name: /查看大图/ })).toBeVisible()
  await expect(row.getByTestId('generation-status')).toHaveCount(1)
  await row.getByRole('button', { name: '更多播放控件' }).press('Enter')
  await expect(row.locator('audio')).toBeVisible()
  releaseModelResponse!()
  await expect(row).toHaveAttribute('data-testid', 'chat-message')
  await expect(row.getByText(answerText)).toBeVisible()
  await expect(row.locator('audio')).toBeVisible()
  await row.getByRole('button', { name: '收起播放控件' }).press('Enter')
  await expect(row.getByRole('button', { name: '本轮详情' })).toHaveAttribute('aria-expanded', 'false')
  await expect(row.getByRole('button', { name: '播放语音' })).toBeVisible()
  await expect(row.getByRole('button', { name: /查看大图/ })).toBeVisible()
})

test('同批角色绘图逐张显示场景和顺序，拒绝第二张不掩盖第一张成功', async () => {
  const { id } = await setup(null)
  await setupDrawing(id, true)
  const background = await darkBackground()
  const { global } = await load(id)
  await command({ type: 'global.save', config: { ...global, appearance: { theme: 'dark', background, palette: { base: '#252328' } } } })
  await page.reload(); await openSession(page, '工具验收会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  planDrawing('', []); batchSize = 2; answerText = '只画了清晨的车站。'
  const scenes = ['清晨的车站', '夜晚的车站']
  toolArgs = () => ({ scene: scenes.shift() })
  await sendInChat('画两张车站')
  const { runId } = await waiting(id), approval = drawingApproval()
  await expect(approval.card.getByText('清晨的车站').filter({ visible: true })).toBeInViewport({ ratio: 1 })
  await expect(approval.card).toContainText('第 1/2 张')
  await expect(approval.card.getByText(/聊天模型只收到文字/)).toBeInViewport()
  await expect(approval.allow).toBeInViewport({ ratio: 1 })
  await captureWindow(app, test.info().outputPath('drawing-first.png'))
  await approval.allow.press('Enter')
  await expect(approval.card.getByText('夜晚的车站').filter({ visible: true })).toBeInViewport({ ratio: 1 })
  await expect(approval.card).toContainText('第 2/2 张')
  await expect(page.getByText('已批准，等待同批请求')).toBeVisible()
  await captureWindow(app, test.info().outputPath('drawing-second.png'))
  await approval.deny.click()
  const saved = await finish(id, runId)
  expect(saved.illustrations?.map(p => p.prompt)).toEqual(['清晨的车站'])
  await expect(page.getByText('1 张成功 · 1 张已拒绝')).toBeVisible()
  await captureWindow(app, test.info().outputPath('drawing-mixed.png'))
  const image = saved.replyResources!.find(item => item.versionKey === runId && item.content.kind === 'image')!
  batchSize = 1
  const next = await requestDrawingInChat(id, '沿用第一张图画个雪景', [image.id])
  await expect(approval.card).not.toContainText('第 1/2 张')
  await expect(approval.card.getByText('沿用第一张图画个雪景').filter({ visible: true })).toBeInViewport({ ratio: 1 })
  await expect(approval.allow).toBeInViewport({ ratio: 1 })
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  await captureWindow(app, test.info().outputPath('drawing-reuse.png'))
  await approval.mode.selectOption({ label: '本轮自动绘图' })
  await expect(approval.deny).toBeInViewport({ ratio: 1 })
  await approval.deny.click()
  await finish(id, next.runId)
})

test('绘图服务拒绝请求时模型收到具体原因，密钥和原始响应不进入工具记录', async () => {
  const { id } = await setup(null)
  await setupDrawing(id, false)
  await page.evaluate(url => window.drawing.saveKey('compatible', 'synthetic-drawing-secret', url), endpoint)
  generatedPng = undefined
  const runId = await requestDrawing(id, '画一座灯塔')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  const saved = await finish(id, runId)
  const result = requests[1].messages.find(message => message.role === 'tool')?.content
  expect(result).toMatch(/HTTP 429.*今日绘图额度已耗尽.*已隐藏/)
  expect(saved.toolCalls.find(c => c.runId === runId)).toMatchObject({ status: 'failed', result: expect.stringContaining('今日绘图额度已耗尽') })
  expect(JSON.stringify([requests, saved.toolCalls])).not.toMatch(/synthetic-drawing-secret|private-debug-data/)
  expect(saved.illustrations).toHaveLength(0)
})

test('角色自动绘图可直接选用先前会话插画，撤销自动绘图后恢复确认', async () => {
  const { id } = await setup(null)
  await setupDrawing(id, true)
  const seed = await requestDrawing(id, '海边的小屋')
  const first = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: seed, callId: first.callId, approvalId: first.approval!.id, decision: { duration: 'session', range: 'all' } })
  const saved = await finish(id, seed)
  expect(saved.toolGrants.map(g => g.scope)).toEqual([expect.stringContaining(drawingAutoScope)])
  const original = saved.replyResources!.find(r => r.versionKey === seed && r.content.kind === 'image')!
  const changed = await requestDrawing(id, '山顶的灯塔')
  expect((await finish(id, changed)).illustrations?.at(-1)).toMatchObject({ runId: changed, prompt: '山顶的灯塔', references: [] })
  expect(imageEdits).toHaveLength(0)

  const reuse = () => requestDrawing(id, '保留小屋，换成雾天', [original.id])
  const referenced = await reuse()
  const after = await finish(id, referenced)
  expect(after.illustrations?.at(-1)).toMatchObject({ runId: referenced, references: [original.content.value] })
  expect(after.toolGrants.map(g => g.scope)).toEqual([expect.stringContaining(drawingAutoScope)])
  expect(imageEdits).toHaveLength(1)

  const [{ id: grantId }] = after.toolGrants
  await command({ type: 'tool.revoke', sessionId: id, grantId })
  expect((await load(id)).toolGrants).toEqual([])
  const stopped = await reuse(), pending = await waiting(id)
  expect(pending.runId).toBe(stopped)
  await denyDrawing(id, pending)
  expect(imageEdits).toHaveLength(1)
})

test('跨实体绘图逐次批准，自动绘图授权不外扩，拒绝或用途不符不上传', async () => {
  const { entity } = await setup(null), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const id = guide.id
  await setupDrawing(id, true)
  const [avatar, reference, visual] = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    return Promise.all([1, 2, 3].map(width => {
      canvas.width = width
      const png = canvas.toDataURL().split(',')[1]
      return window.chatsupiImages.importImage(Uint8Array.from(atob(png), c => c.charCodeAt(0)))
    }))
  })
  const source = (await load()).entities.find(e => e.id === entity.id)!
  await command({ type: 'entity.save', ...source, appearance: { avatar, portrait: visual, cover: null }, imageLibrary: [
    { id: reference, name: '雪地配色', uses: ['drawing'] }, { id: visual, name: '仅展示立绘', uses: ['visual'] },
  ], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSidebarGuide()
  const { runId: seed } = await requestDrawingInChat(id, '雪地')
  const approval = drawingApproval()
  await approval.mode.selectOption({ label: drawingAutoScope }); await approval.enable.click()
  const saved = await finish(id, seed)
  expect(saved.toolGrants.map(g => g.scope)).toEqual([expect.stringContaining(drawingAutoScope)])
  const original = saved.replyResources!.find(r => r.versionKey === seed && r.content.kind === 'image')!
  expect(JSON.stringify(requests)).not.toContain(reference)
  await proposeSetting(id, { scope: 'entity', target: source.id, path: ['imageLibrary'], mode: 'value' }, 'inspect_app_settings')
  await decideSetting(id, true)
  expect(String(requests.at(-1)!.messages.findLast(m => m.role === 'tool')?.content)).toContain(reference)
  const draw = () => requestDrawingInChat(id, '参考角色和场景配色', [avatar, original.id, reference])
  const call = await draw()
  expect(call.approval!.options).toEqual([])
  await expect(approval.card).toContainText('测试画室')
  await expect(approval.card).toContainText(source.name)
  await expect(approval.card).toContainText(/角色头像.*会话插画.*雪地配色/u)
  await expect(approval.mode).toHaveCount(0)
  await expect(approval.card.getByRole('button', { name: /查看大图：图 1.*工具验收实体.*角色头像/ })).toBeVisible()
  await expect(approval.card.getByRole('button', { name: /查看大图：图 3.*雪地配色/ })).toBeVisible()
  await approval.deny.click()
  expect((await finish(id, call.runId)).toolCalls.at(-1)?.status).toBe('denied')
  expect(imageEdits).toHaveLength(0)

  const { runId: accepted } = await draw()
  await approval.allow.click()
  const done = await finish(id, accepted)
  expect(done.illustrations?.at(-1)).toMatchObject({ runId: accepted, references: [avatar, original.content.value, reference] })
  expect(imageEdits).toHaveLength(1)
  expect(imageEdits[0].includes(await readFile(join(profile, 'data', 'assets', 'images', `${reference}.png`)))).toBe(true)
  await command({ type: 'global.save', config: { ...(await load()).global, autoApproveAllTools: true } })
  await denyDrawing(id, await draw())
  expect(imageEdits).toHaveLength(1)
  await command({ type: 'global.save', config: { ...(await load()).global, autoApproveAllTools: false } })
  const blocked = await requestDrawing(id, '使用仅展示立绘', [visual])
  expect((await finish(id, blocked)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('参考图不可用') })
  expect(imageEdits).toHaveLength(1)
  const local = await requestDrawing(id, '只用会话插画', [original.id])
  expect((await finish(id, local)).toolCalls.at(-1)?.authorization?.source).toBe('reused')
})

test('角色绘图可按 ID 复用本会话历史插画，不列出旧版本或已排除消息，不跨会话', async () => {
  const { id, entity } = await setup(null)
  await setupDrawing(id, true)
  answerText = '海边小屋的插画已生成。'
  const first = await requestDrawing(id, '画一张海边小屋')
  const firstCall = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: first, callId: firstCall.callId, approvalId: firstCall.approval!.id, decision: 'once' })
  const saved = await finish(id, first)
  const original = saved.replyResources!.find(resource => resource.content.kind === 'image')!
  expect(saved.toolCalls.find(c => c.runId === first)?.result).toContain('本会话可用作绘图参考图：')
  await page.reload(); await openSession(page, '工具验收会话')
  const requestStart = requests.length, scene = '沿用上次画的小屋，把天气换成雪天'
  const { runId: next, scope } = await requestDrawingInChat(id, scene, [original.id])
  expect(scope).toContain('参考图：会话插画')
  expect(requests[requestStart].tools?.find(t => t.function.name === 'generate_image')?.function.description).toContain(original.id)
  expect(JSON.stringify(requests[requestStart])).not.toMatch(/image_url|data:image/u)
  expect(JSON.stringify(requests[requestStart])).not.toContain(original.content.value as string)
  const approval = drawingApproval()
  await expect(approval.mode).toHaveValue('once')
  await expect(approval.card.getByRole('checkbox')).toHaveCount(0)
  await approval.allow.scrollIntoViewIfNeeded()
  await expect(approval.mode).toBeInViewport()
  const testInfo = test.info()
  await captureWindow(app, testInfo.outputPath('drawing-approval.png'))
  expect(imageEdits).toHaveLength(0)
  await approval.allow.click()
  const changed = await finish(id, next)
  expect(changed.toolGrants).toEqual([])
  expect(changed.illustrations?.at(-1)?.references).toEqual([original.content.value])
  expect(imageEdits).toHaveLength(1)
  const stored = await readFile(join(profile, 'data', 'assets', 'images', `${original.content.value}.png`))
  expect(imageEdits[0].includes(stored)).toBe(true)

  const secondImage = changed.replyResources!.find(resource => resource.versionKey === next && resource.content.kind === 'image')!
  const unlisted = async (sessionId: string, resourceId: string, operation?: Record<string, unknown>) => {
    const requestStart = requests.length
    const run = await requestDrawing(sessionId, scene, [resourceId], operation)
    if (sessionId === id) {
      const call = await waiting(id)
      expect(call.scope).toContain('会话插画 · 历史资源')
      await command({ type: 'tool.approve', sessionId: id, runId: run, callId: call.callId, approvalId: call.approval!.id, decision: 'deny' })
    }
    expect((await finish(sessionId, run)).toolCalls.find(call => call.runId === run)?.status).toBe(sessionId === id ? 'denied' : 'failed')
    expect(requests[requestStart].tools?.find(t => t.function.name === 'generate_image')?.function.description).not.toContain(resourceId)
  }
  await unlisted(id, secondImage.id, { type: 'regenerate', messageId: secondImage.messageId })
  await unlisted(id, secondImage.id)
  await edit(id, { type: 'message.version', messageId: secondImage.messageId, runId: next })
  // 切回原版本后，它的插画重新列入参考图，但仍须批准绘图。
  await page.reload(); await openSession(page, '工具验收会话')
  const { runId: reuse, scope: reuseScope } = await requestDrawingInChat(id, scene, [secondImage.id])
  expect(reuseScope).toContain('参考图：会话插画')
  expect(imageEdits).toHaveLength(1)
  await approval.allow.click()
  expect((await finish(id, reuse)).illustrations?.at(-1)).toMatchObject({ runId: reuse, references: [secondImage.content.value] })
  await edit(id, { type: 'message.save', messageId: original.messageId, role: 'assistant', enabled: false, text: saved.session!.messages.at(-1)!.text })
  await unlisted(id, original.id)
  const other = await command({ type: 'session.create', entityId: entity.id, title: '另一段对话' })
  if (other.kind !== 'session') throw new Error('未创建会话')
  await unlisted(other.id, secondImage.id)
  expect(imageEdits).toHaveLength(2)
})

test('角色绘图只记住相同提示词和参考图的请求，拒绝不保存授权', async () => {
  const { id } = await setup(null)
  await setupDrawing(id, true)
  await page.reload(); await openSession(page, '工具验收会话')
  const { runId: seed } = await requestDrawingInChat(id, '画一座灯塔')
  await drawingApproval().allow.click()
  const original = (await finish(id, seed)).replyResources!.find(r => r.versionKey === seed && r.content.kind === 'image')!
  const approval = drawingApproval(), scene = '保留灯塔，让海面起雾'
  const repeat = () => requestDrawingInChat(id, scene, [original.id])
  const { runId: denied } = await repeat()
  await approval.mode.selectOption({ label: '本会话记住相同绘图请求' }); await approval.deny.click()
  const refused = await finish(id, denied)
  expect(refused.toolCalls.find(c => c.runId === denied)?.status).toBe('denied')
  expect(refused.toolGrants).toEqual([]); expect(imageEdits).toHaveLength(0)

  const { runId: accepted } = await repeat()
  await expect(approval.mode).toHaveValue('once')
  await approval.mode.selectOption({ label: '本会话记住相同绘图请求' })
  // 模拟服务这次返回不同的图片，后续能单独换参考图而保持提示词不变。
  generatedPng = Buffer.from(await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]), 'base64')
  expect(imageEdits).toHaveLength(0)
  await approval.remember.click()
  const saved = await finish(id, accepted)
  expect(saved.toolGrants.map(g => g.scope)).toEqual([expect.stringContaining('绘图请求')])
  expect(saved.illustrations?.at(-1)).toMatchObject({ runId: accepted, prompt: scene, references: [original.content.value] })
  expect(imageEdits).toHaveLength(1)
  const second = saved.replyResources!.find(r => r.versionKey === accepted && r.content.kind === 'image')!

  const same = await requestDrawing(id, scene, [original.id])
  expect((await finish(id, same)).illustrations?.at(-1)).toMatchObject({ runId: same, prompt: scene, references: [original.content.value] })
  expect(imageEdits).toHaveLength(2)
  for (const [prompt, ref] of [['保留灯塔，让海面结冰', original.id], [scene, second.id]]) {
    const call = await requestDrawingInChat(id, prompt, [ref])
    const run = call.runId
    expect(call.args).toMatchObject({ scene: prompt, references: [ref] })
    await expect(approval.mode).toHaveValue('once')
    expect(imageEdits).toHaveLength(2)
    await approval.deny.click()
    expect((await finish(id, run)).toolCalls.find(c => c.runId === run)?.status).toBe('denied')
  }
  expect(imageEdits).toHaveLength(2)
})

test('配置向导：复用草稿中的图片，同名先选实体，确认后只替换头像', async () => {
  const { id } = await setup(), entity = (await load(id)).currentEntity!, name = entity.name
  const duplicate = await command({ type: 'entity.create', name, presetId: null })
  if (duplicate.kind !== 'entity') throw new Error('未建同名实体')
  const asset = await page.evaluate(() => {
    const png = document.createElement('canvas').toDataURL().split(',')[1]
    return window.chatsupiImages.importImage(Uint8Array.from(atob(png), c => c.charCodeAt(0)))
  })
  const appearance = { avatar: null, portrait: asset, background: asset, cover: asset, backgroundWash: 0.3 }
  await command({ type: 'entity.save', ...entity, appearance, imageLibrary: [{ id: asset, name: '本机私有素材名' }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const before = (await load()).entities.find(e => e.id === entity.id)!
  await page.reload(); await openSidebarGuide()
  const catalog = await load(), guide = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const local = page.getByLabel('选择本地图片')
  const png = await readFile('apps/desktop/src/renderer/public/app-icon.png')
  const second = await page.evaluate(() => {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#295866'; ctx.fillRect(0, 0, 300, 150); ctx.fillStyle = '#f3bd65'; ctx.beginPath(); ctx.arc(210, 52, 23, 0, Math.PI * 2); ctx.fill()
    return canvas.toDataURL().split(',')[1]
  })
  await local.setInputFiles([{ name: '图标.png', mimeType: 'image/png', buffer: png }, { name: '本机私有素材名.png', mimeType: 'image/png', buffer: Buffer.from(second, 'base64') }])
  await expect(page.getByAltText('待发送图片 2')).toBeVisible()
  await captureWindow(app, test.info().outputPath('chat-image-draft.png'))
  const submit = page.getByRole('button', { name: '发送', exact: true })
  await submit.click(); await expect(page.getByRole('alert')).toContainText('支持图片输入')
  await expect(page.getByAltText('待发送图片 2')).toBeVisible(); expect(requests).toHaveLength(0)
  await enableImageInput(guide); responsePlan = ['answer']
  await submit.click(); await expect(page.getByAltText('消息附图 2')).toBeVisible()
  await expect(page.getByAltText('待发送图片 1')).toHaveCount(0)
  await expect.poll(async () => (await load(guide)).runs.at(-1)?.status).toBe('succeeded')
  const sent = (await load(guide)).session!.messages.find(m => m.images?.length)!
  expect(sent.text).toBe('')
  const images = sent.images!, used = images[1]
  const parts = requests[0].messages.findLast(m => m.role === 'user')!.content as { type: string; text?: string; image_url?: {url: string} }[]
  expect(parts.map(p => p.type)).toEqual(['text', 'image_url', 'text', 'image_url'])
  expect(parts[2].text).toContain(used.resourceId); expect(parts[3].image_url?.url).toMatch(/^data:image\/png;base64,/u)
  expect(parts[1].image_url?.url).not.toBe(parts[3].image_url?.url)
  await captureWindow(app, test.info().outputPath('chat-image-message.png'))
  toolNames = ['update_entity_profile']; toolArgs = () => ({ target: name, imageField: 'avatar', resourceId: used.resourceId }); responsePlan = ['tool', 'answer']
  await sendInChat(`把刚才第二张图设为${name}的头像`)
  const run = (await waiting(guide)).runId
  await page.getByRole('group', { name: '选择本次操作的对象' }).getByRole('button', { name: new RegExp(entity.id.slice(-8)) }).click()
  await expect(page.getByAltText('新头像预览')).toHaveAttribute('src', `chatsupi-image://local/${used.assetId}.png`)
  expect((await load()).entities.find(e => e.id === entity.id)).toEqual(before)
  await page.getByRole('button', { name: '应用本次修改' }).click(); await finish(guide, run)
  const after = await load()
  expect(after.entities.find(e => e.id === entity.id)).toEqual({ ...before, revision: before.revision + 1, appearance: { ...appearance, avatar: used.assetId } })
  expect(after.entities.find(e => e.id === duplicate.id)!.appearance?.avatar).toBeFalsy()
  await expect(page.getByRole('button', { name, exact: true }).locator(`img[src="chatsupi-image://local/${used.assetId}.png"]`)).toHaveCount(1)
  expect(JSON.stringify(requests)).not.toMatch(new RegExp(`${asset}|${used.assetId}|本机私有素材名|chatsupi-image:`))
  expect(requests.at(-1)!.messages.find(m => Array.isArray(m.content))?.content).toEqual(parts)
})

test('配置向导：没附图时就地选图，拒绝或过期的预览不保存', async () => {
  const { entity } = await setup(); await page.reload(); await openSidebarGuide()
  const catalog = await load(), guide = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  await enableImageInput(guide)
  const request = async () => {
    planSetting({ target: entity.id, imageField: 'avatar' }, 'update_entity_profile')
    await sendInChat('更新头像')
    return waiting(guide)
  }
  const pending = await request()
  const approve = { type: 'tool.approve' as const, sessionId: guide, runId: pending.runId, callId: pending.callId, approvalId: pending.approval!.id, decision: 'once' as const }
  await expect(command(approve)).rejects.toThrow('请选择本机图片')
  await expect(command({ ...approve, imageChoice: randomUUID() })).rejects.toThrow('图片素材不存在')
  await page.getByRole('group', { name: '等待选择配置图片' }).getByRole('button', { name: '选择图片' }).click()
  const file = page.getByRole('group', { name: '本机图片', exact: true }).locator('input[type="file"]')
  await file.setInputFiles({ name: '损坏.png', mimeType: 'image/png', buffer: Buffer.from('not an image') })
  const crop = page.getByRole('dialog', { name: '编辑本机图片' }); await expect(crop.getByRole('alert')).toContainText('请选择 PNG')
  await crop.getByRole('button', { name: '取消' }).click()
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1])
  await file.setInputFiles({ name: '不传给模型.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await crop.getByRole('button', { name: '使用原图' }).click()
  const card = page.getByTestId('tool-call').filter({ has: page.getByRole('button', { name: '拒绝调用' }) })
  await expect(card.getByAltText('新头像预览')).toBeVisible()
  const preview = (await load(guide)).toolCalls.at(-1)?.changePreview
  if (preview?.kind !== 'configuration' || !preview.image) throw new Error('缺少图片预览')
  expect((await load()).entities.find(e => e.id === entity.id)?.appearance?.avatar).toBeFalsy()
  await card.getByRole('button', { name: '拒绝调用' }).click(); await finish(guide, pending.runId)
  const before = (await load()).entities.find(e => e.id === entity.id)!
  expect(before.appearance?.avatar).toBeFalsy()
  await page.getByLabel('选择本地图片').setInputFiles({ name: '不传给模型.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByAltText('待发送图片 1')).toBeVisible()
  const second = await request()
  const renamed = '已经手动改名'
  await command({ type: 'entity.save', ...before, name: renamed, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.getByRole('button', { name: '应用本次修改' }).click(); const result = await finish(guide, second.runId)
  expect(result.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('实体已更新') })
  await expect(page.getByTestId('tool-call').getByText('实体已更新，请重新加载后编辑', { exact: true })).toBeVisible()
  expect(result.entities.find(e => e.id === entity.id)).toEqual({ ...before, name: renamed, revision: before.revision + 1 })
  expect(JSON.stringify(requests)).not.toContain(preview.image.id); expect(JSON.stringify(requests)).not.toContain('不传给模型.png')
})

test('配置向导：给出图片地址时改为确认下载，不再要求手选', async () => {
  const { entity } = await setup(); await page.reload(); await openSidebarGuide()
  const catalog = await load(), guide = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const remote = 'https://example.invalid/avatar.png'
  // 在本用例独立的主进程拦截解析：拒绝时不应查域名，确认后也不访问外网。
  const lookups = await app.evaluateHandle(() => {
    const hosts: string[] = []
    const dns = process.getBuiltinModule('node:dns/promises')
    dns.lookup = async (host: string) => { hosts.push(host); throw new Error('合成的域名解析失败') }
    process.getBuiltinModule('node:module').syncBuiltinESMExports()
    return hosts
  })
  const avatar = (imageUrl: string) => ({ target: entity.id, imageField: 'avatar', imageUrl })
  const request = async () => {
    planSetting(avatar(remote), 'update_entity_profile')
    await sendInChat('用官网立绘换头像')
    return waiting(guide)
  }
  const pending = await request(), run = pending.runId
  expect(pending.imageRequest).toMatchObject({ label: '头像', url: remote })
  const card = page.getByRole('group', { name: '等待选择配置图片' })
  await expect(card).toContainText('下载并预览'); await expect(card.getByRole('button', { name: '选择图片' })).toHaveCount(0)
  const approve = { type: 'tool.approve' as const, sessionId: guide, runId: pending.runId, callId: pending.callId, approvalId: pending.approval!.id, decision: 'once' as const }
  await expect(command({ ...approve, imageChoice: randomUUID() })).rejects.toThrow()
  await command({ ...approve, decision: 'deny' }); await finish(guide, run)
  expect((await load()).entities.find(e => e.id === entity.id)?.appearance?.avatar).toBeFalsy()
  const second = (await request()).runId
  await expect(card).toBeVisible()
  expect(await lookups.jsonValue()).toEqual([])
  await page.getByRole('button', { name: '下载并预览' }).click()
  expect((await finish(guide, second)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('无法解析目标网站域名') })
  expect(await lookups.jsonValue()).toEqual([new URL(remote).hostname])
  const blocked = await proposeSetting(guide, avatar(`${endpoint}/avatar.png`), 'update_entity_profile')
  const refused = await finish(guide, blocked)
  expect(refused.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('公共 HTTP(S) 地址') })
  expect(refused.toolCalls.at(-1)?.imageRequest).toBeUndefined()
  expect((await load()).entities.find(e => e.id === entity.id)?.appearance?.avatar).toBeFalsy()
  expect(JSON.stringify(requests)).not.toContain('iVBORw0KGgo')
})

test('配置向导：改名和默认展示不要求选图，不改变会话的显式设置', async () => {
  const { id } = await setup(), view = await load(id), entity = view.currentEntity!
  const settings = { ...view.session!.settings, replyDisplayMode: 'chronological' as const }
  await edit(id, { type: 'session.settings', settings })
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  toolNames = ['update_entity_profile']; toolArgs = () => ({ target: entity.id, name: '青林', replyDisplayMode: 'compact' }); responsePlan = ['tool', 'answer']
  await edit(guide.id, { type: 'send', text: '改名为青林，默认集中收起回复过程' })
  const call = await waiting(guide.id)
  expect(call.changePreview).toMatchObject({ kind: 'configuration', text: expect.stringContaining('集中收起') })
  await command({ type: 'tool.approve', sessionId: guide.id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' }); await finish(guide.id, call.runId)
  const after = await load(id)
  expect(after.currentEntity).toEqual({ ...entity, name: '青林', revision: entity.revision + 1, replyDisplayMode: 'compact' })
  expect(after.session!.settings).toEqual(settings)
})

async function sendInChat(text: string) {
  await page.getByRole('textbox', { name: '输入消息' }).fill(text)
  await page.getByRole('button', { name: '发送', exact: true }).click()
}
function planSetting(args: object, name = 'update_app_settings') {
  toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']
}
async function proposeSetting(id: string, args: object, name?: string) {
  planSetting(args, name)
  const run = await edit(id, { type: 'send', text: '处理指定设置' }); if (run.kind !== 'run') throw new Error('未开始运行')
  return run.id
}
async function decideSetting(id: string, allow: boolean) {
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: allow ? 'once' : 'deny' })
  return finish(id, call.runId)
}
const setField = (path: string[], value: unknown) => ({ path, value })
const receipt = (state: Awaited<ReturnType<typeof load>>) => JSON.parse(JSON.parse(state.toolCalls.at(-1)!.result).content[0].text)

test('配置向导：查内置指南不读个人设置，搜索只返回摘要，单独查阅主题才包含操作示例', async () => {
  await setup()
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const lookup = async (args: object) => {
    const run = await proposeSetting(guide.id, args, 'lookup_guide')
    const state = await finish(guide.id, run)
    expect(state.toolCalls.at(-1)?.authorization?.source).toBe('automatic')
    return receipt(state)
  }
  const results = await lookup({ query: 'module.include 覆盖' })
  expect(results.topics).toContainEqual(expect.objectContaining({ topic: 'session-overrides' }))
  expect(results.topics.every((t: object) => !('content' in t))).toBe(true)
  expect((await lookup({ topic: 'session-overrides' })).content).toContain('"field":"content"')
  expect(JSON.stringify(requests)).not.toMatch(/工具验收实体|chatsupi-tool-e2e-|完整示例：/)
})

test('配置向导：追加和局部替换不丢原文，匹配不唯一不提议，独立规则不改已有会话', async () => {
  const { entity, id } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const original = (await load(id)).currentEntity!, rule = original.instances[0]
  const text = '保留原句 6719。\n逐章点评，逐章汇总。'
  await command({ type: 'entity.save', ...original, instances: [{ ...rule, config: { ...rule.config, text, template: true } }, ...original.instances.slice(1)], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const propose = (args: object) => proposeSetting(guide.id, { target: entity.id, ...args }, 'set_entity_instruction')
  const append = { operation: 'append', text: '不代写。' }
  await propose(append)
  const expected = `${text}\n不代写。`
  expect((await waiting(guide.id)).changePreview?.text).toContain(expected)
  expect(receipt(await decideSetting(guide.id, false))).toMatchObject({ status: 'denied' })
  expect((await load(id)).currentEntity!.instances[0].config.text).toBe(text)
  await propose(append)
  const applied = receipt(await decideSetting(guide.id, true))
  expect(applied).toMatchObject({ status: 'applied', entityId: entity.id, instanceId: rule.instanceId, operation: 'append' })
  expect((await load(id)).currentEntity!.instances[0].config).toMatchObject({ text: expected, template: true })
  const bad = await propose({ operation: 'invalid', text: '不接受未知操作' })
  const rejected = receipt(await finish(guide.id, bad))
  expect(rejected).toMatchObject({ status: 'invalid_arguments' })
  expect(JSON.parse(String(requests.at(-1)!.messages.findLast(m => m.role === 'tool')!.content))).toEqual(rejected)
  const check = async () => {
    const call = await waiting(guide.id)
    expect(call.changePreview).toBeUndefined()
    expect(call.approval?.onceLabel).toBe('允许检查匹配')
    await command({ type: 'tool.approve', sessionId: guide.id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  }
  await propose({ operation: 'replace_text', match: '逐章点评', text: '不应写入' })
  expect(receipt(await decideSetting(guide.id, false))).toMatchObject({ status: 'denied' })
  for (const match of ['逐章', '不存在']) {
    const run = await propose({ operation: 'replace_text', match, text: '不应写入' })
    await check()
    const failed = await finish(guide.id, run)
    expect(failed.toolCalls.at(-1)?.changePreview).toBeUndefined()
    expect(receipt(failed)).toMatchObject({ status: 'invalid_arguments' })
  }
  await propose({ operation: 'replace_text', instruction: applied.instanceId, match: '逐章点评', text: '字面量 $&' })
  await check()
  expect((await waiting(guide.id)).changePreview?.text).toContain('字面量 $&')
  await decideSetting(guide.id, true)
  expect(JSON.stringify(requests)).not.toContain('保留原句 6719')
  const current = (await load(id)).currentEntity!
  expect(current.instances[0].config.text).toBe(expected.replace('逐章点评', () => '字面量 $&'))
  await propose({ operation: 'create', name: '附录', text: '查证来源。' })
  const created = receipt(await decideSetting(guide.id, true)), saved = await load(id)
  expect(saved.currentEntity!.instances.slice(0, -1)).toEqual(current.instances)
  expect(saved.currentEntity!.instances.at(-1)).toMatchObject({ instanceId: created.instanceId, name: '附录', config: { text: '查证来源。', template: false } })
  expect(saved.session!.context.includedInstances).not.toContain(created.instanceId)
  await propose({ ...append, instruction: created.instanceId })
  await waiting(guide.id)
  await command({ type: 'entity.save', ...saved.currentEntity!, name: '已改名', confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ status: 'version_conflict' })
  expect((await load(id)).currentEntity!.instances).toEqual(saved.currentEntity!.instances)
})

test('配置向导：按会话和成员诊断目录、工具和模型，不返回路径和消息，不复用其他成员的授权', async () => {
  const { entity } = await setup(), peer = await command({ type: 'entity.create', name: '乙', presetId: null })
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session' || peer.kind !== 'entity') throw new Error('初始化失败')
  const { global } = await load(), model = { ...global.models[0], name: '自选', id: randomUUID() }
  await command({ type: 'global.save', config: { ...global, models: [...global.models, model] } })
  const room = await command({ type: 'scene.create', memberIds: [peer.id, entity.id], name: '读书会', background: '', options: { members: { [entity.id]: { modelProfileId: model.id } } } })
  if (room.kind !== 'session') throw new Error('未创建多人会话')
  await edit(room.id, { type: 'message.insert', role: 'user', text: '私人内容 8392' })
  const before = (await load(room.id)).session!
  const diagnose = (memberId: string, capability = 'file-tools') => proposeSetting(guide.id, { scope: 'session', target: room.id, memberId, capability }, 'diagnose_configuration')
  await diagnose(entity.id)
  const pending = await waiting(guide.id)
  expect(pending.scope).toContain(entity.id)
  await command({ type: 'tool.approve', sessionId: guide.id, runId: pending.runId, callId: pending.callId, approvalId: pending.approval!.id, decision: { duration: 'session', range: 'resource' } })
  expect(receipt(await finish(guide.id, pending.runId))).toMatchObject({ memberId: entity.id, workspaceConfigured: false, installed: true,
    instances: [{ included: true, active: true, tools: expect.arrayContaining([expect.objectContaining({ name: 'read_file', visible: false })]) }] })
  await diagnose(peer.id)
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ memberId: peer.id, installed: false })
  await diagnose(entity.id, 'model')
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ source: 'member', modelProfileId: model.id, sessionModelProfileId: before.settings.modelProfileId })
  expect((await load(room.id)).session).toEqual(before)
  await edit(room.id, { type: 'session.settings', settings: { ...before.settings, workspaceDirectory: directory } })
  const run = await diagnose(entity.id)
  expect(receipt(await finish(guide.id, run))).toMatchObject({ workspaceConfigured: true, instances: [{ tools: expect.arrayContaining([expect.objectContaining({ name: 'read_file', visible: true })]) }] })
  expect(JSON.stringify(requests)).not.toContain('私人内容 8392')
  expect(JSON.stringify(requests)).not.toContain('chatsupi-tool-e2e-')
  expect((await load(room.id)).toolGrants).toEqual([])
})

test('配置向导：空白正文覆盖、只读记忆和世界书命中只返回生效信息', async () => {
  const { entity } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const { global, modules, entities } = await load(), bookId = randomUUID()
  const entry = { name: '不外发的词条', content: '资料 2041', enabled: true, constant: false, secondaryKeys: [], logic: 'and-any' as const,
    caseSensitive: false, wholeWords: false, scanDepth: null, order: 0, position: 'before-character' as const, depth: 0, template: false }
  await command({ type: 'global.save', config: { ...global, worldBooks: [{ id: bookId, name: '私人书库', entries: ['灰港', '灯塔'].map(key => ({ ...entry, id: randomUUID(), keys: [key] })) }] } })
  const add = (moduleId: string, config: object) => {
    const definition = modules.find(m => m.moduleId === moduleId)!
    return { moduleId, name: definition.name, enabled: true, instanceId: randomUUID(), configVersion: definition.configVersion, config: { ...definition.defaultConfig, ...config } }
  }
  const memory = add('memory', { scope: 'entity' }), books = add('world-books', { bookIds: [bookId] })
  entity.instances[0].config.template = false
  await command({ type: 'entity.save', ...entities.find(e => e.id === entity.id)!, instances: [...entity.instances, memory, books], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const target = await command({ type: 'session.create', entityId: entity.id })
  if (target.kind !== 'session') throw new Error('未创建会话')
  const item = (await load(target.id)).session!.context.entries.find(e => e.source.kind === 'module' && e.source.instanceId === entity.instances[0].instanceId)!
  await edit(target.id, { type: 'entry.save', entryId: item.id, enabled: true, mode: { kind: 'history', position: 'end', role: 'user' }, override: '', template: true })
  await edit(target.id, { type: 'memory.read-only', instanceId: memory.instanceId, readOnly: true })
  await edit(target.id, { type: 'message.insert', role: 'user', text: '灰港停船。' })
  const diagnose = async (capability: string, instanceId?: string) => {
    await proposeSetting(guide.id, { scope: 'session', target: target.id, capability, instanceId }, 'diagnose_configuration')
    return receipt(await decideSetting(guide.id, true))
  }
  expect(await diagnose('context-text', entity.instances[0].instanceId)).toMatchObject({ instances: [{
    entries: [{ entryId: item.id, overridden: true, emptyOverride: true, template: true, defaultTemplate: false, mode: 'history', defaultMode: 'system', placementDiffers: true }],
    reasons: expect.arrayContaining([expect.stringContaining('空正文'), expect.stringContaining('「恢复默认」下的「正文」')]),
  }] })
  expect(await diagnose('memory')).toMatchObject({ instances: [{ memory: { scope: 'entity', readOnly: true, operations: [] } }] })
  expect(await diagnose('world-books')).toMatchObject({ instances: [{ worldBooks: { selectedCount: 1, hits: { keyword: 1 }, excluded: { 'condition-unmet': 1 } } }] })
  expect(JSON.stringify(requests)).not.toMatch(/私人书库|灰港|灯塔|资料 2041|不外发的词条/)
})

async function managementRoom(overrides: Record<string, unknown> = {}) {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  const entity = await command({ type: 'entity.create', name: '星遥', presetId: null })
  if (entity.kind !== 'entity') throw new Error('未创建管理员')
  const state = await load(), module = state.modules.find(m => m.moduleId === 'scene-member-management')
  expect(module?.name).toBe('场景成员与会话管理')
  const manager = state.entities.find(e => e.id === entity.id)!
  manager.instances = [{ instanceId: randomUUID(), moduleId: module!.moduleId, configVersion: module!.configVersion, name: module!.name, enabled: true, config: { ...module!.defaultConfig, ...overrides } }]
  await command({ type: 'entity.save', ...manager, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const single = await command({ type: 'session.create', entityId: manager.id })
  if (single.kind !== 'session') throw new Error('未创建单聊')
  const direct = single.id
  const peer = await command({ type: 'entity.create', name: '林清', presetId: null })
  const guest = await command({ type: 'entity.create', name: '名册外通用成员', presetId: null })
  if (peer.kind !== 'entity' || guest.kind !== 'entity') throw new Error('未创建成员')
  const first = await command({ type: 'scene.create', name: '集团', memberIds: [manager.id, peer.id], background: '', options: { history: 'present' } })
  if (first.kind !== 'session' || !first.sceneId) throw new Error('未创建场景')
  const room = await command({ type: 'scene.session', sceneId: first.sceneId, memberIds: [manager.id], title: '会议' })
  const other = await command({ type: 'scene.create', name: '外部', memberIds: [peer.id], background: '' })
  if (room.kind !== 'session' || other.kind !== 'session') throw new Error('未创建会话')
  return { id: room.id, sceneId: first.sceneId, first: first.id, other: other.id, direct, manager, peer: peer.id, guest: guest.id }
}

test('场景成员与会话管理：在当前场景另开对话，不跳转，删除须逐次确认', async () => {
  const { id, sceneId, manager, peer, guest } = await managementRoom({ deleteSession: true, inviteScope: 'general' })
  await page.reload()
  await openSession(page, '会议')
  const before = await load(id)
  const create = (args: object) => proposeSetting(id, args, 'create_scene_session')
  for (const args of [{ memberIds: [guest] }, { memberIds: [peer, peer] }, { asInitial: true }, { target: sceneId }]) {
    const run = await create(args)
    expect((await finish(id, run)).toolCalls.at(-1)?.status).toBe('failed')
  }
  const args = { title: '项目筹备会', situation: '讨论下月活动', memberIds: [peer, manager.id] }
  await create(args)
  const preview = (await waiting(id)).changePreview?.text
  for (const value of ['集团', args.title, args.situation, '林清', '星遥']) expect(preview).toContain(value)
  expect((await decideSetting(id, false)).sessions).toHaveLength(before.sessions.length)
  await create(args)
  const after = await decideSetting(id, true), created = receipt(after).sessionId
  expect(after.scenes).toEqual(before.scenes)
  expect(after.sessions).toHaveLength(before.sessions.length + 1)
  expect((await load(created)).session).toMatchObject({ title: args.title, messages: [],
    scene: { id: sceneId, situation: args.situation, memberIds: args.memberIds, nextSpeakerId: peer } })
  await expect(page.getByRole('button', { name: '会议', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: args.title, exact: true })).toBeVisible()
  await command({ type: 'global.save', config: { ...after.global, autoApproveAllTools: true } })
  planSetting({ sessionId: created }, 'delete_scene_session')
  await sendInChat('删除项目筹备会')
  const pending = await waiting(id)
  expect(pending.approval?.options).toEqual([])
  expect(pending.changePreview?.text).toContain('无法撤销')
  await page.getByRole('button', { name: '确认删除会话', exact: true }).click()
  const done = await finish(id, pending.runId)
  expect(done.toolCalls.at(-1)?.authorization).toEqual({ source: 'once' })
  expect(done.sessions.map(s => s.id)).toEqual(before.sessions.map(s => s.id))
  await expect(page.getByRole('button', { name: args.title, exact: true })).toHaveCount(0)
})

test('场景成员管理：默认只在名册内邀请，批准后到发言结束才入场', async () => {
  const { id, sceneId, manager, peer, guest, other, direct } = await managementRoom()
  const state = await load(id)
  expect(state.tools.map(t => t.name)).toContain('invite_scene_member')
  expect(state.tools.map(t => t.name)).not.toContain('update_app_settings')
  await proposeSetting(id, {}, 'list_scene_members')
  const listed = await decideSetting(id, true)
  const result = listed.toolCalls.at(-1)!.result
  expect(result).toContain(peer)
  for (const hidden of [guest, other, direct]) expect(result).not.toContain(hidden)
  for (const args of [{ entityId: guest }, { entityId: peer, sessionId: other }, { entityId: peer, sessionId: direct }, { entityId: manager.id }]) {
    const run = await proposeSetting(id, args, 'invite_scene_member')
    expect((await finish(id, run)).toolCalls.at(-1)!.status).toBe('failed')
  }
  await proposeSetting(id, { entityId: peer }, 'invite_scene_member')
  const pending = await waiting(id)
  for (const label of ['集团', '会议', '林清', '仅在场期间']) expect(pending.changePreview?.text).toContain(label)
  expect((await decideSetting(id, false)).session!.scene!.memberIds).toEqual([manager.id])
  const runId = await proposeSetting(id, { entityId: peer }, 'invite_scene_member')
  const call = await waiting(id)
  holdAfterTool = true
  await command({ type: 'tool.approve', sessionId: id, runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await expect.poll(() => !!releaseModelResponse).toBe(true)
  expect((await load(id)).session!.scene!.memberIds).toEqual([manager.id])
  releaseModelResponse!()
  const after = await finish(id, runId)
  expect(after.session!.scene).toMatchObject({ memberIds: [manager.id, peer], nextSpeakerId: peer })
  expect(after.memberViews![peer].context.hiddenMessages).toContain(after.session!.messages[0].id)
  expect(after.scenes.find(s => s.id === sceneId)).toEqual(state.scenes.find(s => s.id === sceneId))
  expect(after.session!.messages.at(-1)?.speaker?.id).toBe(manager.id)
})

test('场景成员管理：提交前复核受邀实体，停止发言不撤销已批准的安排', async () => {
  const { id, peer, manager } = await managementRoom()
  const schedule = async () => {
    const runId = await proposeSetting(id, { entityId: peer }, 'invite_scene_member')
    const call = await waiting(id)
    holdAfterTool = true
    await command({ type: 'tool.approve', sessionId: id, runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
    await expect.poll(() => !!releaseModelResponse).toBe(true)
    return runId
  }
  const first = await schedule()
  const entity = (await load()).entities.find(e => e.id === peer)!
  await command({ type: 'entity.save', ...entity, name: '审批后更名', confirmedRemovedIds: [], confirmedSessionIds: [] })
  holdAfterTool = false; releaseModelResponse!(); releaseModelResponse = undefined
  const stale = await finish(id, first)
  expect(stale.session!.scene!.memberIds).toEqual([manager.id])
  expect(stale.session!.messages.at(-1)?.speaker?.id).toBe(manager.id)
  const second = await schedule()
  await command({ type: 'stop', sessionId: id, runId: second })
  const stopped = await finish(id, second)
  expect(stopped.runs.find(r => r.id === second)?.status).toBe('cancelled')
  expect(stopped.session!.scene).toMatchObject({ memberIds: [manager.id, peer], nextSpeakerId: manager.id })
})

test('场景成员管理：可选通用实体，只能邀请到本场景，其他操作可独立关闭', async () => {
  const { id, sceneId, manager, peer, guest, first, other, direct } = await managementRoom()
  await page.reload()
  await page.getByRole('button', { name: '集团', exact: true }).click()
  await page.getByRole('region', { name: '场景主页' }).getByRole('button', { name: '场景设置' }).click()
  await page.getByRole('button', { name: '编辑成员：星遥' }).click()
  await page.getByRole('button', { name: '单独配置成员模块' }).click()
  await page.getByRole('button', { name: '配置场景成员与会话管理', exact: true }).click()
  const scope = page.getByRole('combobox', { name: '可邀请范围', exact: true })
  await expect(scope).toHaveValue('roster')
  await scope.selectOption({ label: '本场景名册及通用实体' })
  await expect(page.getByRole('checkbox', { name: '删除其他空闲会话', exact: true })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: '指定下一位发言者', exact: true })).toHaveCount(0)
  for (const name of ['查看会话详情与本场情况', '新建场景会话', '修改会话标题、本场情况与发言顺序',
    '安排成员离场', '创建场景专属实体', '修改场景内身份与角色设定', '装配上下文文本或记忆本',
    '查看成员配置、模块与模型目录', '配置成员名称、分组、发言模型与回复展示', '设置成员图片与管理素材库', '管理成员模块与配置', '复制成员为场景专属实体']) {
    await page.getByRole('checkbox', { name, exact: true }).uncheck()
  }
  await page.getByRole('button', { name: '保存场景' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await load(id)
  expect(state.entities.find(e => e.id === manager.id)!.instances[0].config.inviteScope).toBe('roster')
  expect(state.tools.map(t => t.name).sort()).toEqual(['invite_scene_member', 'list_scene_members'])
  expect((await load(direct)).tools).toHaveLength(0)
  const outside = state.scenes.find(s => s.id === state.sessions.find(s => s.id === other)!.sceneId)!
  const exclusive = await command({ type: 'entity.scene', name: '外场专属', sceneId: outside.id, revision: outside.revision, source: { preset: null } })
  if (exclusive.kind !== 'entity') throw new Error('未创建外场专属实体')
  await proposeSetting(id, {}, 'list_scene_members')
  const listed = (await decideSetting(id, true)).toolCalls.at(-1)!.result
  expect(listed).toContain(guest)
  expect(listed).not.toContain(exclusive.id)
  for (const [sessionId, entityId] of [[id, exclusive.id], [other, guest]]) {
    const run = await proposeSetting(id, { sessionId, entityId }, 'invite_scene_member')
    expect((await finish(id, run)).toolCalls.at(-1)!.status).toBe('failed')
  }
  await proposeSetting(id, { sessionId: first, entityId: guest, history: 'all' }, 'invite_scene_member')
  expect((await waiting(id)).changePreview?.text).toContain('全部参与上下文')
  const after = await decideSetting(id, true)
  expect(after.scenes.find(s => s.id === sceneId)!.memberIds).toEqual([manager.id, peer])
  expect(after.session!.scene!.memberIds).toEqual([manager.id])
  expect((await load(first)).session!.scene!.memberIds).toEqual([manager.id, peer, guest])
})

test('场景成员管理：一轮内创建、配置、邀请后按新阵容轮流，原实体与其他会话阵容不变', async () => {
  const { id, sceneId, manager, first } = await managementRoom()
  const before = await load(id)
  responsePlan = ['tool', 'tool', 'tool', 'tool', 'answer']
  toolNames = ['create_scene_member']
  let entityId = ''
  toolArgs = name => {
    if (name === 'create_scene_member') return { name: '小林', description: '分析员', personality: '开朗' }
    if (!entityId) entityId = JSON.parse(String(requests.at(-1)!.messages.findLast(m => m.role === 'tool')!.content).split('\n').at(-1)!).entityId
    if (name === 'edit_scene_member') return { entityId, name: '林博士', role: '研究员', personality: '严谨' }
    if (name === 'attach_scene_member_module') return { entityId, name: '会议规则', capability: 'context_text', text: '先列出实验结果。' }
    return { entityId }
  }
  const run = await edit(id, { type: 'send', text: '找一位新研究员来开会' })
  if (run.kind !== 'run') throw new Error('未开始生成')
  for (const next of ['edit_scene_member', 'attach_scene_member_module', 'invite_scene_member', '']) {
    const call = await waiting(id)
    expect(call.name).toBe(toolNames[0])
    expect(call.changePreview?.kind).toBe('configuration')
    toolNames = [next]
    await command({ type: 'tool.approve', sessionId: id, runId: run.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  }
  const after = await finish(id, run.id)
  expect(after.sessions).toHaveLength(before.sessions.length)
  expect(after.entityLibrary[entityId].sceneId).toBe(sceneId)
  expect(after.entities.find(e => e.id === entityId)).toMatchObject({ name: '小林', instances: [{ moduleId: 'character', config: { personality: '开朗' } }] })
  expect(after.currentEntity).toMatchObject({ id: entityId, name: '林博士', instances: [
    { moduleId: 'character', config: { personality: '严谨', description: '分析员' } }, { moduleId: 'context-text', config: { text: '先列出实验结果。' } },
  ] })
  expect(after.session!.scene).toMatchObject({ memberIds: [manager.id, entityId], nextSpeakerId: entityId })
  expect((await load(first)).session!.scene!.memberIds).toEqual(before.sessions.find(s => s.id === first)!.memberIds)
  await edit(id, { type: 'session.speaker', speakerId: manager.id })
  await proposeSetting(id, { entityId }, 'dismiss_scene_member')
  const left = await decideSetting(id, true)
  expect(left.session!.scene!.memberIds).toEqual([manager.id])
  expect(left.scenes.find(s => s.id === sceneId)!.memberIds).toContain(entityId)
})

test('场景成员管理：不能装配管理工具、通过预设提权或修改名册外的实体', async () => {
  const { id, guest, peer, sceneId } = await managementRoom({ inviteScope: 'general' })
  const initial = await load(id)
  for (const [tool, args] of [
    ['attach_scene_member_module', { entityId: peer, name: '越权', capability: 'configuration-tools' }],
    ['create_scene_member', { name: '越权', preset: 'assistant' }],
    ['edit_scene_member', { entityId: guest, role: '名册外实体' }],
    ['edit_scene_member', { entityId: peer, instances: [] }],
    ['dismiss_scene_member', { entityId: initial.session!.entityId }],
  ] as const) {
    const run = await proposeSetting(id, args, tool)
    const state = await finish(id, run)
    expect(state.toolCalls.find(c => c.runId === run)?.status).toBe('failed')
    expect(state.scenes.find(s => s.id === sceneId)).toEqual(initial.scenes.find(s => s.id === sceneId))
    expect(state.entities).toEqual(initial.entities)
  }
})

test('配置向导：邀请已有实体到指定场景会话，目标变化时不覆盖新阵容', async () => {
  const { id, peer, guest, direct, manager } = await managementRoom()
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const invite = (sessionId: string) => proposeSetting(guide.id, { sessionId, entityId: peer }, 'invite_session_member')
  const invalid = await invite(direct)
  expect((await finish(guide.id, invalid)).toolCalls.at(-1)?.status).toBe('failed')
  await invite(id); await waiting(guide.id)
  await edit(id, { type: 'session.members', memberIds: [manager.id, guest], situation: '会议进行中' })
  const conflict = await decideSetting(guide.id, true)
  expect(conflict.toolCalls.at(-1)?.status).toBe('failed')
  expect(receipt(conflict)).toMatchObject({ status: 'version_conflict' })
  expect((await load(id)).session!.scene!.memberIds).toEqual([manager.id, guest])
  await invite(id); await decideSetting(guide.id, true)
  expect((await load(id)).session!.scene).toMatchObject({ memberIds: [manager.id, guest, peer], situation: '会议进行中' })
})

test('配置图片同时带附图和 URL 时拒绝，两种工具均不发起下载或修改审批', async () => {
  const { entity } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const asset = await page.evaluate(() => {
    const png = document.createElement('canvas').toDataURL().split(',')[1]
    return window.chatsupiImages.importImage(Uint8Array.from(atob(png), c => c.charCodeAt(0)))
  })
  await enableImageInput(guide.id)
  const before = (await load()).entities.find(e => e.id === entity.id)
  const url = 'https://example.invalid/avatar.png'
  for (const [name, args] of [
    ['update_entity_profile', { target: entity.id, imageField: 'avatar', imageUrl: url }],
    ['update_app_settings', { scope: 'entity', target: entity.id, edits: [{ op: 'image', path: ['appearance', 'avatar'], url }] }],
  ] as const) {
    toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']
    const run = await edit(guide.id, { type: 'send', text: '用本轮附图换头像', imageIds: [asset] })
    if (run.kind !== 'run') throw new Error('未开始运行')
    const done = await finish(guide.id, run.id), call = done.toolCalls.find(c => c.runId === run.id)!
    expect(call).toMatchObject({ status: 'failed', result: expect.stringContaining('本轮已有附图') })
    expect(call.scope).not.toContain('下载')
    expect(call.imageRequest).toBeUndefined()
    expect(call.changePreview).toBeUndefined()
    expect(done.entities.find(e => e.id === entity.id)).toEqual(before)
  }
  const bad = await proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [{ ...setField(['name'], '不应保存'), url }] })
  expect((await finish(guide.id, bad)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('edits.0.url') })
})

test('通用设置：非法图片路径、空白目标与整份配置读取在审批前给出修正位置', async () => {
  const { entity } = await setup()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const before = (await load()).global.appearance
  const badImage = { scope: 'global', edits: [{ op: 'image', path: ['appearance', 'avatar'], url: 'https://example.test/image.png' }] }
  const run = await proposeSetting(guide.id, badImage)
  const failed = (await finish(guide.id, run)).toolCalls.at(-1)!
  expect(failed).toMatchObject({ status: 'failed', result: expect.stringContaining('edits.0.path') })
  expect(failed.imageRequest).toBeUndefined(); expect(failed.changePreview).toBeUndefined()
  expect((await load()).global.appearance).toEqual(before)

  const whitespace = await proposeSetting(guide.id, { target: '   ', name: '不会保存' }, 'update_entity_profile')
  expect((await finish(guide.id, whitespace)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('target：') })
  expect((await load()).entities.find(e => e.id === entity.id)!.name).toBe(entity.name)
  const root = await proposeSetting(guide.id, { scope: 'catalog', path: [], mode: 'value' }, 'inspect_app_settings')
  expect((await finish(guide.id, root)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('非空配置路径') })
})

test('通用设置：把设置页 ID 当作字段会失败，提示的字段名可用于重试', async () => {
  await setup()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const inspect = (path: string[], mode: 'schema' | 'list') => proposeSetting(guide.id, { scope: 'global', path, mode }, 'inspect_app_settings')
  await inspect(['image-presets'], 'list')
  const failed = (await decideSetting(guide.id, true)).toolCalls.at(-1)!
  expect(failed.status).toBe('failed')
  expect(failed.result).toContain('全局设置没有名为「image-presets」的可读顶层字段')
  expect(failed.result).toContain('请改用「imagePresets」')
  const schemaRun = await inspect([], 'schema')
  const schema = (await finish(guide.id, schemaRun)).toolCalls.at(-1)!
  expect(JSON.parse(JSON.parse(schema.result).content[0].text)).toContain('imagePresets')
  await inspect(['imagePresets'], 'list')
  const retried = (await decideSetting(guide.id, true)).toolCalls.at(-1)!
  expect(retried.status).toBe('succeeded')
})

test('配置向导：随机源目录不含条目，按 ID 授权读取，内置源只读且可打开设置页', async () => {
  await setup()
  const source = { id: randomUUID(), name: '取景地', entries: [{ text: '仅授权读取后可见的海港-7812', weight: 3 }, { text: '森林', weight: 1 }] }
  await command({ type: 'global.save', config: { ...(await load()).global, randomSources: [source] } })
  await page.reload(); await openSidebarGuide()
  const catalog = await load(), id = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const inspect = (mode: 'schema' | 'list' | 'value', ...path: string[]) => proposeSetting(id, { scope: 'global', mode, path: ['randomSources', ...path] }, 'inspect_app_settings')
  const schema = (await finish(id, await inspect('schema'))).toolCalls.at(-1)!
  expect(schema.authorization?.source).toBe('automatic')
  for (const hint of ['random.from', 'random.weighted::70::普通::25::稀有::5::传说', '通用词库', 'template', '$new:', 'weight']) expect(schema.result).toContain(hint)
  expect(schema.result).not.toContain(source.name)
  const read = async (mode: 'list' | 'value', ...path: string[]) => {
    await inspect(mode, ...path)
    const call = (await decideSetting(id, true)).toolCalls.at(-1)!
    expect(call.status).toBe('succeeded')
    return JSON.parse(JSON.parse(call.result).content[0].text)
  }
  const sources = await read('list')
  expect(sources).toEqual([
    { id: expect.any(String), name: '通用词库', builtin: true, entryCount: expect.any(Number) },
    { id: source.id, index: 0, name: source.name, builtin: false, entryCount: 2 },
  ])
  expect(await read('list', source.id, 'entries')).toEqual({ entryCount: 2 })
  expect(JSON.stringify(requests)).not.toContain(source.entries[0].text)
  expect(await read('value', source.id)).toEqual(source)
  const builtinId = sources[0].id
  expect(await read('value', builtinId, 'entries', '0')).toEqual({ text: expect.any(String), weight: 1 })
  const remove = await proposeSetting(id, { scope: 'global', edits: [{ op: 'remove', path: ['randomSources', builtinId] }] })
  expect((await finish(id, remove)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('只读') })
  const link = await proposeSetting(id, { page: 'random-sources' }, 'show_local_settings')
  expect((await finish(id, link)).global.randomSources).toEqual([source])
  await page.getByRole('button', { name: '打开「随机源库」' }).click()
  await expect(page.getByRole('dialog', { name: '全局设置' })).toContainText(source.name)
})

test('配置向导：随机源增删改经过预览，实体上下文文本开启模板后按名称抽取', async () => {
  const { entity } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const id = guide.id, before = (await load()).global
  const append = (name: string, entries: string[]) => ({ op: 'append', path: ['randomSources'], value: { id: `$new:${name}`, name, entries: entries.map(text => ({ text })) } })
  const create = { scope: 'global', edits: [append('天气', ['晴天', '小雨']), append('临时词库', ['木屋'])] }
  await proposeSetting(id, create)
  expect((await waiting(id)).changePreview?.text).toContain('小雨')
  expect((await decideSetting(id, false)).global).toEqual(before)
  await proposeSetting(id, create)
  const added = await decideSetting(id, true)
  const [weather, temporary] = added.global.randomSources!
  expect(JSON.parse(JSON.parse(added.toolCalls.at(-1)!.result).content[0].text)).toMatchObject({ status: 'applied', createdIds: { '$new:天气': weather.id, '$new:临时词库': temporary.id } })
  expect(weather).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/), name: '天气', entries: [{ text: '晴天', weight: 1 }, { text: '小雨', weight: 1 }] })
  await proposeSetting(id, { scope: 'global', edits: [
    { op: 'remove', path: ['randomSources', temporary.id] },
    setField(['randomSources', weather.id, 'entries', '0', 'weight'], 0),
    setField(['randomSources', weather.id, 'entries', '1'], { text: '晨雾', weight: 7 }),
  ] })
  const preview = (await waiting(id)).changePreview!.text
  for (const text of ['临时词库', 'weight', '小雨', '晨雾']) expect(preview).toContain(text)
  expect((await decideSetting(id, true)).global.randomSources).toEqual([{ ...weather, entries: [{ text: '晴天', weight: 0 }, { text: '晨雾', weight: 7 }] }])

  const instance = entity.instances.find(i => i.moduleId === 'context-text' && !i.config.template)!
  const config = ['instances', instance.instanceId, 'config']
  await proposeSetting(id, { scope: 'entity', target: entity.id, edits: [
    setField([...config, 'text'], '场景天气：{{random.weighted::0::暴雪::1::{{random.from::天气}}}}'), setField([...config, 'template'], true),
  ] })
  await decideSetting(id, true)
  const created = await command({ type: 'session.create', entityId: entity.id })
  if (created.kind !== 'session') throw new Error('未创建会话')
  const input = await page.evaluate(async sessionId => {
    const { session } = await window.chatsupiChat.load(sessionId)
    const result = await window.chatsupiChat.previewInput({ type: 'send', text: '开始', sessionId, version: session!.version })
    if (!result.ok) throw new Error(result.error)
    return JSON.stringify(result.messages)
  }, created.id)
  expect(input).toContain('场景天气：晨雾')
  expect(input).not.toMatch(/random\.(from|weighted)|暴雪/)
})

test('实验性自动批准：向导不能切换授权模式，自动保存其他设置时保留开关', async () => {
  await setup()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const id = guide.id
  const update = async (field: string, value: boolean) => finish(id, await proposeSetting(id, { scope: 'global', edits: [setField([field], value)] }))
  const denied = await update('autoApproveAllTools', true)
  expect(denied.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('可编辑的顶层字段') })
  expect(denied.global.autoApproveAllTools).toBe(false)
  await command({ type: 'global.save', config: { ...denied.global, autoApproveAllTools: true } })
  const applied = await update('hideExperimentalModules', false)
  expect(applied.global).toMatchObject({ hideExperimentalModules: false, autoApproveAllTools: true })
  expect(applied.toolCalls.at(-1)).toMatchObject({ status: 'succeeded', authorization: { source: 'experimental-auto' }, changePreview: { kind: 'configuration' } })
  expect((await update('autoApproveAllTools', false)).global).toEqual(applied.global)
  const schema = await proposeSetting(id, { scope: 'global', path: [], mode: 'schema' }, 'inspect_app_settings')
  const call = (await finish(id, schema)).toolCalls.at(-1)!
  expect(call.authorization?.source).toBe('automatic')
  expect(call.result).not.toContain('autoApproveAllTools')
})

test('实验性自动批准：同名对象和本机图片仍由用户选择，选完自动应用', async () => {
  const { entity } = await setup(), duplicate = await command({ type: 'entity.create', name: entity.name, presetId: null })
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session' || duplicate.kind !== 'entity') throw new Error('未创建同名实体或打开向导')
  await command({ type: 'global.save', config: { ...(await load()).global, autoApproveAllTools: true } })
  const runId = await proposeSetting(guide.id, { target: entity.name, imageField: 'avatar' }, 'update_entity_profile')
  const target = await waiting(guide.id)
  expect(target.targetChoices?.map(t => t.id)).toEqual(expect.arrayContaining([entity.id, duplicate.id]))
  expect(target.approval?.notice).toContain('自动批准')
  // 运行中关闭开关，只影响下一轮生成。
  await command({ type: 'global.save', config: { ...(await load()).global, autoApproveAllTools: false } })
  const approval = { type: 'tool.approve' as const, sessionId: guide.id, runId, callId: target.callId, decision: 'once' as const }
  await command({ ...approval, approvalId: target.approval!.id, targetChoice: duplicate.id })
  const image = await waiting(guide.id)
  expect(image.imageRequest?.shape).toBe('avatar')
  expect(image.approval?.notice).toContain('自动批准')
  const imageChoice = await page.evaluate(() => {
    const png = document.createElement('canvas').toDataURL().split(',')[1]
    return window.chatsupiImages.importImage(Uint8Array.from(atob(png), c => c.charCodeAt(0)))
  })
  await command({ ...approval, approvalId: image.approval!.id, imageChoice })
  const done = await finish(guide.id, runId)
  expect(done.toolCalls.at(-1)).toMatchObject({ status: 'succeeded', authorization: { source: 'experimental-auto' } })
  expect(done.entities.find(e => e.id === duplicate.id)?.appearance?.avatar).toBe(imageChoice)
  expect(done.entities.find(e => e.id === entity.id)?.appearance?.avatar).toBeFalsy()
})

test('通用设置：文本 true 和布尔值分开保存，类型错误在预览前指出字段并允许修正', async () => {
  const { entity } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const instance = entity.instances.find(i => i.moduleId === 'file-tools')!
  const propose = (enabled: boolean | string) => proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [
    { path: ['name'], value: 'true' }, { op: 'set', path: ['instances', instance.instanceId, 'enabled'], value: enabled },
  ] })
  const rejected = await finish(guide.id, await propose('false'))
  const failure = rejected.toolCalls.at(-1)!
  expect(failure.result).toMatch(/enabled.*布尔.*false/)
  expect(failure.changePreview).toBeUndefined()
  expect(rejected.entities.find(e => e.id === entity.id)?.name).toBe(entity.name)
  await propose(false)
  const preview = (await waiting(guide.id)).changePreview!.text
  expect(preview).toContain('新值："true"')
  expect(preview).toContain('新值：false')
  const saved = (await decideSetting(guide.id, true)).entities.find(e => e.id === entity.id)!
  expect(saved.name).toBe('true')
  expect(saved.instances.find(i => i.instanceId === instance.instanceId)?.enabled).toBe(false)
})

test('通用设置：全局多字段一次批准才生效，主题即时更新，拒绝与过期不写入', async () => {
  await setup(); await page.reload(); await openSidebarGuide()
  const initial = await load(), id = initial.sessions.find(s => s.entityId === initial.guideEntityId)!.id
  const args = { scope: 'global', edits: [setField(['chatPreferences','sendShortcut'], 'modifier-enter'), setField(['appearance','theme'], 'dark'), setField(['runBudget','requests'], 6)] }
  await proposeSetting(id, args); await decideSetting(id, false); expect((await load()).global).toEqual(initial.global)
  await proposeSetting(id, args); await waiting(id)
  await command({ type: 'global.save', config: { ...initial.global, hideExperimentalModules: false } })
  const stale = await decideSetting(id, true); expect(stale.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('已更新') }); expect(stale.global.appearance).toEqual(initial.global.appearance)
  planSetting(args)
  await sendInChat('把主题改为深色，使用组合键发送，每次运行最多请求六次')
  await expect(page.getByText('全局设置修改', { exact: true })).toBeVisible()
  const applied = await decideSetting(id, true); expect(applied.global).toMatchObject({ chatPreferences: { sendShortcut: 'modifier-enter' }, appearance: { theme: 'dark' }, runBudget: { requests: 6 }, hideExperimentalModules: false })
  expect(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
  await page.getByRole('button', { name: '打开「全局设置」' }).click(); await expect(page.getByRole('dialog', { name: '全局设置' })).toBeVisible()
})

test('视觉联动：向导查询、处理模型与设计合并试演，批准后可继续修改', async () => {
  const { entity, id } = await setup(null), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const schemaRun = await proposeSetting(guide.id, { scope: 'entity', path: ['visualLink'], mode: 'schema' }, 'inspect_app_settings')
  expect((await finish(guide.id, schemaRun)).toolCalls.at(-1)).toMatchObject({ status: 'succeeded', result: expect.stringContaining('scenes') })
  const read = { scope: 'entity', target: entity.id, path: ['visualLink'], mode: 'value' }
  await proposeSetting(guide.id, read, 'inspect_app_settings')
  const result = await decideSetting(guide.id, true)
  const data = JSON.parse(JSON.parse(result.toolCalls.at(-1)!.result).content[0].text)
  expect(data.existing).toBeNull(); expect(data.fields[0].label).toBe('实体名称')
  data.optionalExtractor.config.flow.after[0].step.model = result.global.defaultModelProfileId
  data.append.config.design = data.example
  const append = (value: unknown) => ({ op: 'append', path: data.path, value })
  const invalid = await proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [append(data.append)] })
  expect((await finish(guide.id, invalid)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('未公开或条件类型不符') })
  const propose = { scope: 'entity', target: entity.id, edits: [append(data.optionalExtractor), append(data.append)] }
  await proposeSetting(guide.id, propose)
  const preview = (await waiting(guide.id)).changePreview
  expect(preview).toMatchObject({ kind: 'configuration', text: expect.stringContaining('额外请求'), visualTrial: { fields: [expect.objectContaining({ kind: 'text' })] } })
  await decideSetting(guide.id, false)
  expect((await load(id)).currentEntity!.instances).toHaveLength(entity.instances.length)
  await page.reload(); await openSession(page, (await load(guide.id)).session!.title)
  planSetting(propose)
  await sendInChat('试演微笑时靠近的效果')
  const trial = page.getByRole('region', { name: '试演视觉联动' })
  await trial.getByRole('button', { name: '试演「微笑时靠近」' }).click()
  await expect(trial).toContainText('立绘表现：微笑时靠近')
  await expect(trial).toContainText('测试模型')
  await expect(trial).toContainText('表情 等于 微笑')
  await captureWindow(app, test.info().outputPath('guide-visual-trial.png'))
  await decideSetting(guide.id, true)
  const saved = (await load(id)).currentEntity!, link = saved.instances.find(i => i.moduleId === 'visual-link')!
  const source = saved.instances.find(i => i.moduleId === 'processing-flow')!
  const extractor = (source.config.flow as import('@chatsupi/core/processing').ProcessingFlow).after[0]
  expect(link.config.design).toMatchObject({ rules: [{ when: [{ ref: { source: { $instance: extractor.id } } }] }] })
  const path = ['instances', link.instanceId, 'config', 'design', 'rules', '0', 'set', 'motion']
  await proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [setField(path, 'float')] })
  expect((await waiting(guide.id)).changePreview).toMatchObject({ visualTrial: { design: { rules: [{ set: { motion: 'float' } }] } } })
  await decideSetting(guide.id, true)
  expect((await load(id)).currentEntity!.instances.find(i => i.moduleId === 'visual-link')!.config.design).toMatchObject({ rules: [{ set: { motion: 'float' } }] })
})

test('配置向导：创建场景专属实体只加入指定名册，不创建单聊，拒绝或场景变化不留下实体', async () => {
  const { entity } = await setup(null)
  const guide = await command({ type: 'guide.open' })
  const room = await command({ type: 'scene.create', name: '山房', memberIds: [entity.id], background: '' })
  if (guide.kind !== 'session' || room.kind !== 'session' || !room.sceneId) throw new Error('未打开向导或创建场景')
  await command({ type: 'scene.create', name: '山房', memberIds: [entity.id], background: '另一座山房' })
  const initial = await load(), scene = initial.scenes.find(s => s.id === room.sceneId)!
  const create = (sceneId: string) => proposeSetting(guide.id, {
    name: '店长', preset: '基础助手', sceneId, instructions: '负责值班。', capabilities: ['entity_memory'],
  }, 'create_chat_entity')
  const missing = await create(randomUUID())
  expect((await finish(guide.id, missing)).toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('场景') })
  await create(scene.id)
  const pending = await waiting(guide.id)
  expect(pending.changePreview?.text).toContain('「山房」专属')
  expect(pending.changePreview?.text).toContain(scene.id)
  expect(pending.changePreview?.text).toContain('不创建单聊')
  expect(pending.changePreview?.text).not.toContain('模型配置')
  const refused = await decideSetting(guide.id, false)
  expect(refused.entities).toEqual(initial.entities)
  expect(refused.scenes).toEqual(initial.scenes)

  await create(scene.id); await waiting(guide.id)
  await command({ type: 'scene.save', ...scene, background: '周末营业' })
  const stale = await decideSetting(guide.id, true)
  expect(stale.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('场景已变化') })
  expect(stale.entities).toEqual(initial.entities)
  expect(stale.scenes.find(s => s.id === scene.id)?.memberIds).toEqual(scene.memberIds)

  await create(scene.id)
  const saved = await decideSetting(guide.id, true)
  const created = saved.entities.find(e => e.name === '店长')!
  expect(created.instances.map(i => i.name)).toContain('参考资料')
  expect(created.instances.some(i => i.config.text === '负责值班。')).toBe(true)
  expect(created.instances.some(i => i.config.scope === 'entity')).toBe(true)
  expect(saved.entityLibrary[created.id].sceneId).toBe(scene.id)
  expect(saved.scenes.find(s => s.id === scene.id)?.memberIds).toEqual([entity.id, created.id])
  expect(saved.scenes.find(s => s.id !== scene.id)?.memberIds).toEqual([entity.id])
  expect(saved.sessions.map(s => s.id).sort()).toEqual(initial.sessions.map(s => s.id).sort())
  expect((await load(room.id)).session!.scene!.memberIds).toEqual([entity.id])
  const result = requests.at(-1)!.messages.findLast(m => m.role === 'tool')!.content
  expect(JSON.parse(String(result))).toMatchObject({ status: 'applied', entityId: created.id, sceneId: scene.id, instanceIds: created.instances.map(i => i.instanceId) })
  expect(JSON.parse(String(result))).not.toHaveProperty('sessionId')
})

test('配置向导：读取和变更实体归属，拒绝或过期时不改名册', async () => {
  const { entity, id } = await setup(null)
  const guide = await command({ type: 'guide.open' })
  const peer = await command({ type: 'entity.create', presetId: null, name: '站长' })
  if (guide.kind !== 'session' || peer.kind !== 'entity') throw new Error('未打开向导或创建成员')
  await command({ type: 'scene.create', memberIds: [peer.id], name: '车站', background: '' })
  const initial = await load(id), scene = initial.scenes[0]
  const assign = (value: string | null) => proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [setField(['sceneId'], value)] })
  await assign(scene.id)
  expect((await waiting(guide.id)).changePreview?.text).toContain('「车站」专属')
  await decideSetting(guide.id, false)
  expect((await load()).scenes).toEqual(initial.scenes)
  await assign(scene.id)
  await waiting(guide.id)
  await command({ type: 'scene.save', ...scene, name: '中央站' })
  expect((await decideSetting(guide.id, true)).toolCalls.at(-1)?.status).toBe('failed')
  expect((await load()).entityLibrary[entity.id]?.sceneId).toBeFalsy()
  await assign(scene.id)
  const applied = await decideSetting(guide.id, true)
  expect(applied.entityLibrary[entity.id].sceneId).toBe(scene.id)
  expect(applied.scenes[0].memberIds).toEqual([peer.id, entity.id])
  expect((await load(id)).session).toEqual(initial.session)
  await proposeSetting(guide.id, { scope: 'entity', target: entity.id, mode: 'value', path: ['sceneId'] }, 'inspect_app_settings')
  expect((await decideSetting(guide.id, true)).toolCalls.at(-1)?.result).toContain(scene.id)
  await assign(null)
  const restored = await decideSetting(guide.id, true)
  expect(restored.entityLibrary[entity.id].sceneId).toBeNull()
  expect(restored.scenes).toEqual(applied.scenes)
})

test('配置向导：初始会话转换须批准，目录和回执不泄露消息正文', async () => {
  const { entity, id } = await setup(null)
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  await edit(id, { type: 'message.insert', role: 'user', text: '聊天里的私人正文' })
  const save = () => proposeSetting(guide.id, { scope: 'session', target: id, action: { kind: 'save', title: '初遇' } }, 'manage_initial_session')
  await save()
  expect((await waiting(guide.id)).changePreview?.text).toContain('导出时会分享')
  expect((await decideSetting(guide.id, false)).initialSessions).toHaveLength(0)
  await save()
  const saved = await decideSetting(guide.id, true)
  const initialId = receipt(saved).initialId
  expect(initialId).toBe(saved.initialSessions[0].id)
  expect(saved.toolCalls.at(-1)!.result).not.toContain('聊天里的私人正文')
  await proposeSetting(guide.id, { scope: 'entity', target: entity.id, path: ['initialSessions'], mode: 'list' }, 'inspect_app_settings')
  const list = (await decideSetting(guide.id, true)).toolCalls.at(-1)!.result
  expect(list).toContain(initialId)
  expect(list).not.toContain('聊天里的私人正文')
  const manage = async (action: object) => {
    await proposeSetting(guide.id, { scope: 'entity', target: entity.id, initialId, action }, 'manage_initial_session')
    return decideSetting(guide.id, true)
  }
  await manage({ kind: 'append', messages: [{ role: 'assistant', text: '你好' }] })
  const copy = receipt(await manage({ kind: 'start' })).sessionId
  expect((await load(copy)).session!.messages.map(m => m.text)).toEqual(['聊天里的私人正文', '你好'])
  const ordinary = await manage({ kind: 'convert' })
  expect(ordinary.initialSessions).toHaveLength(0)
  expect((await load(receipt(ordinary).sessionId)).session!.messages.at(-1)?.text).toBe('你好')
  expect((await load(id)).session!.messages.map(m => m.text)).toEqual(['聊天里的私人正文'])
  const room = await command({ type: 'scene.create', name: '山房', memberIds: [entity.id], background: '' })
  if (room.kind !== 'session') throw new Error('未创建场景')
  await proposeSetting(guide.id, { scope: 'scene', target: room.sceneId, title: '夜谈', asInitial: true }, 'create_session')
  expect((await waiting(guide.id)).changePreview?.text).toContain('同时保存为初始会话')
  const ready = await decideSetting(guide.id, true)
  expect(ready.initialSessions).toMatchObject([{ id: receipt(ready).initialId, sourceId: receipt(ready).sessionId, ownerId: room.sceneId, title: '夜谈' }])
})

test('配置向导：新建会话只写入选中的同名场景，一次批准保存标题、阵容和本场情况', async () => {
  const { entity } = await setup(null)
  const peer = await command({ type: 'entity.create', name: '乔', presetId: null })
  if (peer.kind !== 'entity') throw new Error('未创建成员')
  const name = '山房'
  await command({ type: 'scene.create', name, memberIds: [entity.id], background: '另一座山房' })
  const first = await command({ type: 'scene.create', name, memberIds: [entity.id, peer.id], background: '每周选书',
    options: { members: { [peer.id]: { name: '领读者' } } } })
  if (first.kind !== 'session' || !first.sceneId) throw new Error('未创建场景')
  const scene = (await load()).scenes.find(s => s.id === first.sceneId)!
  const local = await command({ type: 'entity.scene', name: '店长', sceneId: scene.id, revision: scene.revision, source: { preset: null } })
  if (local.kind !== 'entity') throw new Error('未创建专属成员')
  await page.reload()
  await openSidebarGuide()
  const before = await load(first.id), id = before.sessions.find(s => s.entityId === before.guideEntityId)!.id
  expect((await load(id)).tools.map(t => t.name)).toContain('create_session')
  const title = '闭店后', situation = '两人商量下次的书单。', memberIds = [local.id, peer.id]
  const runId = await proposeSetting(id, { scope: 'scene', target: name, title, memberIds, situation }, 'create_session')
  const choice = await waiting(id)
  expect(choice.targetChoices?.map(t => t.id)).toEqual(expect.arrayContaining(before.scenes.map(s => s.id)))
  await command({ type: 'tool.approve', sessionId: id, runId, callId: choice.callId, approvalId: choice.approval!.id, decision: 'once', targetChoice: scene.id })
  const preview = (await waiting(id)).changePreview
  for (const value of [scene.id, title, '店长', '领读者', situation]) expect(preview?.text).toContain(value)
  expect((await load()).sessions).toHaveLength(before.sessions.length)
  const done = await decideSetting(id, true)
  expect(done.scenes).toEqual(before.scenes)
  expect(done.sessions).toHaveLength(before.sessions.length + 1)
  const created = done.sessions.find(s => s.title === title)!
  expect(created).toMatchObject({ sceneId: scene.id, memberIds })
  const result = JSON.parse(done.toolCalls.find(c => c.runId === runId)!.result)
  expect(result.details.sessionId).toBe(created.id)
  expect(result.content[0].text).toContain(created.id)
  const view = await load(created.id)
  expect(view.session).toMatchObject({ messages: [], scene: { situation, background: '每周选书', nextSpeakerId: local.id } })
  expect((await load(first.id)).session).toEqual(before.session)
  await page.getByRole('button', { name: `打开「${name} / ${title}」`, exact: true }).click()
  await expect(page.getByText('下一位：店长', { exact: true })).toBeVisible()
  responsePlan = ['answer']
  const reply = await edit(created.id, { type: 'send', text: '下次读什么？' })
  if (reply.kind !== 'run') throw new Error('未开始生成')
  const replied = await finish(created.id, reply.id)
  expect(replied.session!.messages.at(-1)?.text).toBe(answerText)
  expect(replied.generatingTitles).not.toContain(created.id)
  expect(replied.session!.title).toBe(title)
})

test('配置向导：新建会话可为已有实体另开单聊，也可直接使用场景默认阵容', async () => {
  const { entity, id: original } = await setup(null)
  const guide = await command({ type: 'guide.open' })
  const peer = await command({ type: 'entity.create', name: '乔', presetId: null })
  if (guide.kind !== 'session' || peer.kind !== 'entity') throw new Error('未打开向导或创建成员')
  const memberIds = [peer.id, entity.id]
  const first = await command({ type: 'scene.create', name: '山房', memberIds, background: '' })
  if (first.kind !== 'session') throw new Error('未创建场景')
  const before = await load(original), title = '第三章修改'
  await proposeSetting(guide.id, { scope: 'entity', target: entity.name, title }, 'create_session')
  const pending = await waiting(guide.id)
  expect(pending.changePreview?.text).toContain(entity.name)
  expect(pending.changePreview?.text).toContain(title)
  const direct = await decideSetting(guide.id, true)
  const sessionId = JSON.parse(direct.toolCalls.at(-1)!.result).details.sessionId
  expect(sessionId).not.toBe(original)
  const view = await load(sessionId)
  expect(view.session).toMatchObject({ title, entityId: entity.id, settings: { modelProfileId: before.global.defaultModelProfileId, workspaceDirectory: null } })
  expect(view.session!.scene).toBeUndefined()
  expect(view.toolGrants).toEqual([])
  expect((await load(original)).session).toEqual(before.session)
  await proposeSetting(guide.id, { scope: 'scene', target: first.sceneId }, 'create_session')
  const group = await decideSetting(guide.id, true)
  const added = group.sessions.find(s => s.sceneId === first.sceneId && s.id !== first.id)!
  expect(added).toMatchObject({ title: '对话 2', memberIds })
  expect((await load(added.id)).session!.scene).toMatchObject({ nextSpeakerId: peer.id, situation: '' })
  expect(group.entities).toEqual(before.entities)
  expect(group.scenes).toEqual(before.scenes)
})

test('配置向导：新建会话拒绝越界成员、错误参数和过期提案，取消不写入', async () => {
  const { entity } = await setup(null)
  const guide = await command({ type: 'guide.open' })
  const room = await command({ type: 'scene.create', name: '山房', memberIds: [entity.id], background: '' })
  if (guide.kind !== 'session' || room.kind !== 'session' || !room.sceneId) throw new Error('未打开向导或创建场景')
  const scene = (await load()).scenes[0]
  const local = await command({ type: 'entity.scene', name: '店长', sceneId: scene.id, revision: scene.revision, source: { preset: null } })
  if (local.kind !== 'entity') throw new Error('未创建专属成员')
  const before = await load(), group = { scope: 'scene', target: scene.id }, direct = { scope: 'entity', target: entity.id }
  const create = (args: object) => proposeSetting(guide.id, args, 'create_session')
  for (const args of [{ ...group, target: '不存在的场景' }, { ...group, memberIds: [before.guideEntityId] },
    { ...group, memberIds: [entity.id, entity.id] }, { ...direct, target: local.id }, { ...direct, memberIds: [entity.id] }, { ...direct, situation: '只限场景' }]) {
    const run = await create(args)
    const call = (await finish(guide.id, run)).toolCalls.at(-1)!
    expect(call.status).toBe('failed')
    expect(call.changePreview).toBeUndefined()
  }
  await create(direct)
  const denied = await decideSetting(guide.id, false)
  expect(denied.scenes).toEqual(before.scenes)
  expect(denied.sessions.map(s => s.id)).toEqual(before.sessions.map(s => s.id))
  await create(group)
  await waiting(guide.id)
  await command({ type: 'scene.save', ...before.scenes[0], memberIds: [local.id] })
  const stale = await decideSetting(guide.id, true)
  expect(stale.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('重新预览') })
  expect(stale.sessions.map(s => s.id)).toEqual(before.sessions.map(s => s.id))
})

test('配置向导：新建场景经批准后返回两个 ID，同名场景继续配置不串场', async () => {
  const { entity, id: direct } = await setup()
  const peer = await command({ type: 'entity.create', name: '乔', presetId: null })
  if (peer.kind !== 'entity') throw new Error('未创建成员')
  const name = '山房', bookId = randomUUID()
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, worldBooks: [{ id: bookId, name: '山房资料', entries: [{
    id: randomUUID(), name: '馆藏', content: '书房只收录旧版地图', enabled: true, constant: true, keys: [], secondaryKeys: [], logic: 'and-any',
    caseSensitive: false, wholeWords: false, scanDepth: null, order: 0, position: 'before-character', depth: 0, template: false,
  }] }] } })
  await command({ type: 'scene.create', memberIds: [entity.id], name, background: '原场景' })
  await page.reload()
  await openSidebarGuide()
  const before = await load(), id = before.sessions.find(s => s.entityId === before.guideEntityId)!.id
  expect((await load(id)).tools.map(t => t.name)).toContain('create_scene')
  const memory = before.modules.find(m => m.memoryBook)!, books = before.modules.find(m => m.moduleId === 'world-books')!
  const args = { name, memberIds: [peer.id, entity.id], background: '每周选书', options: { history: 'present',
    members: { [peer.id]: { name: '领读者', group: '轮值' } }, instances: [{ instanceId: '$new:会议记录', moduleId: memory.moduleId,
      config: memory.defaultConfig, configVersion: memory.configVersion, name: '会议记录', enabled: true },
    { instanceId: '$new:公共世界书', moduleId: books.moduleId, configVersion: books.configVersion, name: '公共世界书', enabled: true,
      config: { ...books.defaultConfig, bookIds: [bookId] } }] } }
  await proposeSetting(id, args, 'create_scene')
  const proposal = await waiting(id)
  expect(proposal.targetChoices).toBeUndefined()
  expect(proposal.changePreview).toMatchObject({ kind: 'configuration', title: '新建场景「山房」' })
  for (const value of ['乔', '领读者', '同名', '每周选书', '会议记录', '首个会话']) expect(proposal.changePreview?.text).toContain(value)
  await decideSetting(id, false)
  expect((await load()).scenes).toEqual(before.scenes)
  expect((await load()).sessions.map(s => s.id)).toEqual(before.sessions.map(s => s.id))
  toolNames = ['create_scene']; toolArgs = () => args; responsePlan = ['tool', 'tool', 'answer']
  const run = await edit(id, { type: 'send', text: '新建山房，再把公共背景改为周末读书。' })
  if (run.kind !== 'run') throw new Error('未启动运行')
  const create = await waiting(id)
  toolNames = ['update_app_settings']
  toolArgs = () => {
    const result = requests.at(-1)?.messages.findLast(m => m.role === 'tool')?.content
    const ids = typeof result === 'string' ? JSON.parse(result.slice(result.lastIndexOf('\n') + 1)) : {}
    return { scope: 'scene', target: ids.sceneId, edits: [setField(['background'], '周末读书')] }
  }
  await command({ type: 'tool.approve', sessionId: id, runId: run.id, callId: create.callId, approvalId: create.approval!.id, decision: 'once' })
  const update = await waiting(id)
  expect(update.targetChoices).toBeUndefined()
  const catalog = await load(), added = catalog.scenes.find(s => s.id !== before.scenes[0].id)!
  const first = catalog.sessions.find(s => s.sceneId === added.id)!
  expect(update.args).toMatchObject({ target: added.id })
  expect(first.memberIds).toEqual(args.memberIds)
  expect(added).toMatchObject({ background: args.background, memberIds: args.memberIds, options: { history: 'present' } })
  const done = await decideSetting(id, true)
  const createdCall = done.toolCalls.find(c => c.runId === run.id && c.name === 'create_scene')!
  const ids = { sceneId: added.id, sessionId: first.id }
  expect(JSON.parse(createdCall.result).details).toEqual(ids)
  expect(JSON.parse(JSON.parse(createdCall.result).content[0].text)).toMatchObject({ status: 'applied', ...ids })
  const view = await load(first.id)
  expect(view.session!.scene).toMatchObject({ background: '周末读书', nextSpeakerId: peer.id })
  expect(view.currentEntity?.name).toBe('领读者')
  expect(JSON.stringify(view.preview)).toContain('书房只收录旧版地图')
  expect(JSON.stringify(requests)).not.toContain('书房只收录旧版地图')
  expect(view.memoryBooks.some(book => book.scope === 'scene')).toBe(true)
  expect(view.toolGrants).toEqual([])
  expect(view.session!.messages).toEqual([])
  expect(view.scenes[0]).toEqual(before.scenes[0])
  expect((await load(direct)).session!.scene).toBeUndefined()
  await expect(page.getByRole('button', { name: '打开「山房」', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '打开「山房 / 对话 1」', exact: true }).click()
  await expect(page.getByText('下一位：领读者', { exact: true })).toBeVisible()
})

test('配置向导：场景修改找不到对象不自动创建，专属成员、非法图片和过期提案均不写入', async () => {
  const { entity } = await setup(), opened = await command({ type: 'guide.open' })
  if (opened.kind !== 'session') throw new Error('未打开向导')
  const { id } = opened
  const noTarget = await proposeSetting(id, { scope: 'scene', target: '尚不存在', edits: [setField(['background'], '新背景')] })
  expect((await finish(id, noTarget)).toolCalls.at(-1)?.result).toContain('create_scene')
  expect((await load()).scenes).toHaveLength(0)
  await command({ type: 'scene.create', name: '已有', memberIds: [entity.id], background: '' })
  const scene = (await load()).scenes[0]
  const local = await command({ type: 'entity.scene', name: '专属', sceneId: scene.id, revision: scene.revision, source: { preset: null } })
  if (local.kind !== 'entity') throw new Error('未创建专属实体')
  const before = await load()
  await proposeSetting(id, { scope: 'catalog', mode: 'list', path: ['entity'] }, 'inspect_app_settings')
  const catalog = await decideSetting(id, true)
  const rows = JSON.parse(JSON.parse(catalog.toolCalls.at(-1)!.result).content[0].text)
  expect(rows).toContainEqual(expect.objectContaining({ id: local.id, sceneId: scene.id }))
  for (const bad of [{ memberIds: [local.id] }, { memberIds: [randomUUID()] }, { memberIds: [entity.id, entity.id] },
    { memberIds: [entity.id], options: { members: { [entity.id]: { avatar: randomUUID() } } } }]) {
    const run = await proposeSetting(id, { name: '新场景', ...bad }, 'create_scene')
    const call = (await finish(id, run)).toolCalls.at(-1)!
    expect(call.status).toBe('failed')
    expect(call.changePreview).toBeUndefined()
  }
  await proposeSetting(id, { name: '新场景', memberIds: [entity.id] }, 'create_scene')
  await waiting(id)
  const original = before.entities.find(e => e.id === entity.id)!
  await command({ type: 'entity.save', ...original, name: '新名称', confirmedRemovedIds: [], confirmedSessionIds: [] })
  const stale = await decideSetting(id, true)
  expect(stale.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('重新预览') })
  expect(stale.scenes).toEqual(before.scenes)
  expect(stale.sessions.map(s => s.id)).toEqual(before.sessions.map(s => s.id))
})

test('通用设置：场景会话背景必须先预览选图，不能直接写入本机素材 ID', async () => {
  const { entity } = await setup(), guide = await command({ type: 'guide.open' })
  const room = await command({ type: 'scene.create', name: '书房', background: '', memberIds: [entity.id] })
  if (guide.kind !== 'session' || room.kind !== 'session') throw new Error('未打开向导或场景会话')
  const imageChoice = await page.evaluate(() => {
    const png = document.createElement('canvas').toDataURL().split(',')[1]
    return window.chatsupiImages.importImage(Uint8Array.from(atob(png), c => c.charCodeAt(0)))
  })
  const propose = (edit: object) => proposeSetting(guide.id, { scope: 'session', target: room.id, edits: [{ path: ['sceneBackgroundId'], ...edit }] })
  const runId = await propose({ op: 'image' })
  const request = await waiting(guide.id)
  expect(request.imageRequest?.shape).toBe('background')
  await command({ type: 'tool.approve', sessionId: guide.id, runId, callId: request.callId, approvalId: request.approval!.id, decision: 'once', imageChoice })
  expect((await waiting(guide.id)).changePreview).toMatchObject({ image: { id: imageChoice, label: '会话背景' } })
  const background = async () => (await load(room.id)).session!.settings.sceneBackgroundId
  expect(await background()).toBeUndefined()
  await decideSetting(guide.id, true)
  expect(await background()).toBe(imageChoice)
  await propose({ op: 'remove' })
  await decideSetting(guide.id, true)
  expect(await background()).toBeUndefined()
  const rejected = await finish(guide.id, await propose({ op: 'set', value: imageChoice }))
  expect(rejected.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('image') })
})

test('通用设置：编辑实体实例、预设副本、场景与会话，按作用范围独立保存', async () => {
  const { entity, id: direct } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const global = await load(), preset = global.presets.find(p => p.modules.length)!, guideId = global.guideEntityId!
  const group = await command({ type: 'scene.create', memberIds: [entity.id, guideId], name: '山房', background: '旧背景' }); if (group.kind !== 'session') throw new Error('未创建多人会话')
  const apply = async (args: object, name?: string) => { await proposeSetting(guide.id, args, name); const result = await decideSetting(guide.id, true); expect(result.toolCalls.at(-1)?.status).toBe('succeeded'); return result }
  await apply({ scope: 'preset', target: preset.id, edits: [setField(['description'], '独立的模板描述'), setField(['modules',preset.modules[0].templateId,'enabled'], false)] })
  const instance = entity.instances.find(i => i.moduleId === 'file-tools')!
  await apply({ scope: 'entity', target: entity.name, edits: [setField(['instances',instance.instanceId,'config','edit'], true)] })
  const memory = global.modules.find(m => m.memoryBook)!
  await apply({ scope: 'scene', target: '山房', edits: [setField(['background'], '各成员都知道的背景'), setField(['memberIds'], [guideId, entity.id]),
    setField(['options', 'members', entity.id, 'name'], '来访者'), setField(['options', 'history'], 'present'),
    { op: 'append', path: ['options', 'instances'], value: { name: memory.name, moduleId: memory.moduleId, config: memory.defaultConfig, configVersion: memory.configVersion, enabled: true, instanceId: '$new:会议记录' } }] })
  await apply({ scope: 'session', target: group.id, edits: [setField(['autoReplyLimit'], 7), setField(['replyDisplayMode'], 'compact')] })
  await apply({ target: direct, action: 'module.state', fields: { instanceId: instance.instanceId, state: 'disabled' } }, 'adjust_session_option')
  const groupState = await load(group.id), local = await load(direct)
  expect(groupState.session!.scene).toMatchObject({ background: '各成员都知道的背景', memberIds: [entity.id, guideId] }); expect(groupState.session!.settings.autoReplyLimit).toBe(7)
  await proposeSetting(guide.id, { scope: 'scene', target: '山房', path: ['visualLink'], mode: 'value' }, 'inspect_app_settings')
  const inspected = await decideSetting(guide.id, true)
  const design = JSON.parse(JSON.parse(inspected.toolCalls.at(-1)!.result).content[0].text)
  expect(design.path).toEqual(['options', 'instances'])
  expect(design.optionalExtractor).toBeUndefined()
  design.append.config.design = design.example
  await proposeSetting(guide.id, { scope: 'scene', target: '山房', edits: [{ op: 'append', path: design.path, value: design.append }] })
  expect((await waiting(guide.id)).changePreview).toMatchObject({ visualTrial: { design: design.example } })
  await decideSetting(guide.id, true)
  expect((await load(group.id)).visuals?.look.effect).toBe('lights')
  expect(groupState.currentEntity?.name).toBe('来访者')
  expect(groupState.memoryBooks.some(book => book.scope === 'scene')).toBe(true)
  expect(local.currentEntity?.name).toBe(entity.name)
  expect(local.session!.settings.autoReplyLimit).toBeUndefined(); expect(local.session!.context.instanceStates[instance.instanceId]).toBe(false); expect(local.toolGrants).toEqual([])
  expect(local.currentEntity!.instances.find(i => i.instanceId === instance.instanceId)!.config.edit).toBe(true)
  expect(local.presets.find(p => p.id === preset.id)).toMatchObject({ description: '独立的模板描述' }); expect(local.presets.find(p => p.id === preset.id)!.modules[0].enabled).toBe(false)
})

test('切换发言者后，授权仍显示场景成员独立装配的实例', async () => {
  const { entity } = await setup()
  const other = await command({ type: 'entity.create', name: '旅人', presetId: null })
  if (other.kind !== 'entity') throw new Error('未创建成员')
  const file = { ...entity.instances.find(i => i.moduleId === 'file-tools')!, instanceId: randomUUID(), name: '核对资料' }
  const room = await command({ type: 'scene.create', name: '旅行社', background: '', memberIds: [other.id, entity.id], options: {
    members: { [other.id]: { name: '导游', instances: [file] } },
  } })
  if (room.kind !== 'session') throw new Error('未创建会话')
  await command({ type: 'session.rename', sessionId: room.id, title: '结伴旅行' })
  const { settings } = (await load(room.id)).session!
  await edit(room.id, { type: 'session.settings', settings: { ...settings, workspaceDirectory: directory } })
  const recorded = await runWithApproval(room.id, true)
  expect(recorded.toolGrants).toMatchObject([{ actorId: other.id, instanceId: file.instanceId }])
  if (recorded.session!.entityId !== entity.id) await edit(room.id, { type: 'session.speaker', speakerId: entity.id })
  await page.reload(); await openSession(page, '结伴旅行'); await openContextTools()
  const row = page.getByTestId('tool-grant')
  await expect(row).toContainText('导游 · 成员独立 · 核对资料')
  await expect(row).toContainText('其他成员')
})

test('多人配置：读写非当前发言者的工具，成员授权和发言顺序互不影响', async () => {
  const { entity: a } = await setup(), b = await command({ type: 'entity.create', name: '乙', presetId: null })
  const guide = await command({ type: 'guide.open' })
  if (b.kind !== 'entity' || guide.kind !== 'session') throw new Error('未创建目标')
  const other = (await load()).entities.find(e => e.id === b.id)!
  const file = a.instances.find(i => i.moduleId === 'file-tools')!
  const bFile = { ...file, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...other, instances: [bFile], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const room = await command({ type: 'scene.create', memberIds: [b.id, a.id], name: '成员独立设置', background: '' })
  if (room.kind !== 'session') throw new Error('未创建多人会话')
  const settings = (await load(room.id)).session!.settings
  await edit(room.id, { type: 'session.settings', settings: { ...settings, workspaceDirectory: directory } })
  const history = await runWithApproval(room.id)
  expect(history.runs[0].speakerId).toBe(b.id)
  await edit(room.id, { type: 'session.speaker', speakerId: b.id })
  const groupId = (await load(room.id)).toolGroups[0].id
  const approve = (call: Awaited<ReturnType<typeof waiting>>, remember: false | 'session' = false) => command({ type: 'tool.approve', sessionId: guide.id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: remember ? { duration: 'session', range: 'all' } : 'once' })
  const query = (path: string, memberId?: string, mode = 'value') => proposeSetting(guide.id, { scope: 'session', target: room.id, path: [path], mode, memberId }, 'inspect_app_settings')
  const resultOf = async (run: string) => {
    const view = await finish(guide.id, run)
    const call = view.toolCalls.find(c => c.runId === run)!
    return JSON.parse(call.result).content[0].text as string
  }
  const roster = await query('roster'); await approve(await waiting(guide.id))
  expect(JSON.parse(await resultOf(roster))).toMatchObject({ nextSpeakerId: b.id, members: [{ id: b.id, name: '乙' }, { id: a.id, name: a.name }] })
  const missing = await query('tools')
  expect(await resultOf(missing)).toContain('memberId')
  const tools = await query('tools', a.id, 'list'), pending = await waiting(guide.id)
  expect(pending.scope).toContain(a.name)
  await approve(pending, 'session')
  const key = (JSON.parse(await resultOf(tools)) as { name: string; key: string }[]).find(row => row.name === 'read_file')!.key
  expect(key).toHaveLength(64)
  const otherTools = await query('tools', b.id), otherPending = await waiting(guide.id)
  expect(otherPending.scope).toContain('成员「乙」')
  await approve(otherPending)
  const bTools = JSON.parse(await resultOf(otherTools)) as { key: string; name: string; enabled: boolean }[]
  const operation = (toolKey: string, memberId?: string) => proposeSetting(guide.id, { target: room.id, memberId, action: 'tool.state', fields: { key: toolKey, enabled: false } }, 'adjust_session_option')
  const missingWrite = await operation(key)
  expect(await resultOf(missingWrite)).toContain('memberId')
  const wrong = await operation(bTools.find(row => row.name === 'read_file')!.key, a.id)
  await approve(await waiting(guide.id))
  expect((await finish(guide.id, wrong)).toolCalls.at(-1)?.status).toBe('failed')
  const change = await operation(key, a.id), proposal = await waiting(guide.id)
  expect(proposal.changePreview).toMatchObject({ text: expect.stringContaining(`成员「${a.name}」`) })
  await approve(proposal)
  expect((await finish(guide.id, change)).toolCalls.at(-1)?.status).toBe('succeeded')
  const after = await load(room.id)
  expect(after.session!.scene!.nextSpeakerId).toBe(b.id)
  expect(after.tools.find(t => t.name === 'read_file')?.enabled).toBe(true)
  expect(after.memberViews?.[a.id].context.disabledTools).toHaveLength(1)
  expect(after.memberViews?.[b.id].context.disabledTools).toEqual([])
  const preserved = await query('tools', a.id)
  expect(JSON.parse(await resultOf(preserved))).toContainEqual(expect.objectContaining({ name: 'read_file', key, enabled: false }))
  const groups = await query('toolGroups', b.id); await approve(await waiting(guide.id))
  expect(JSON.parse(await resultOf(groups))).toMatchObject([{ id: groupId, enabled: true }])
  const wrongGroup = await proposeSetting(guide.id, { target: room.id, memberId: a.id, action: 'tool.group', fields: { groupId, enabled: false, beforeMessageId: null } }, 'adjust_session_option')
  await approve(await waiting(guide.id))
  expect(await resultOf(wrongGroup)).toContain('工具历史不属于选定成员')
  expect((await load(room.id)).toolGroups).toMatchObject([{ id: groupId, enabled: true }])
})

test('配置向导：未保存的面板草稿能直接预览，PNG 图片真的随工具结果发给模型', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' },
    maxTokens: 256, temperature: null, capabilities: { imageInput: true } })
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const before = await load(guide.id)
  const design = {
    fields: [{ id: 'progress', kind: 'number', label: '进度', min: 0, max: 10, initial: 3, model: false }],
    html: '<details open><summary>宽窄测试</summary><div class="fit"><panel-field ref="progress"></panel-field></div></details>',
    css: `.fit { min-height: 48px; background: #eb173d }
@container status-panel (max-width: 420px) { .fit { background: #2581d2 } }`,
  }
  let candidate = 0
  toolNames = ['preview_status_panel']
  toolArgs = () => {
    const overflowing = candidate++ === 0
    return { source: { kind: 'draft', design: overflowing ? { ...design, css: `${design.css} .fit { min-width: 500px }` } : design },
      theme: overflowing ? 'dark' : 'light' }
  }
  responsePlan = ['tool', 'tool', 'answer']
  const started = await edit(guide.id, { type: 'send', text: '先预览面板，再修正窄窗口的溢出' })
  if (started.kind !== 'run') throw new Error('未开始预览')
  const run = started.id, after = await finish(guide.id, run)
  expect(after.global).toEqual(before.global)
  expect(after.toolGrants).toEqual(before.toolGrants)
  const calls = after.toolCalls.filter(call => call.runId === run)
  expect(calls).toMatchObject(Array.from({ length: 2 }, () => ({ name: 'preview_status_panel', status: 'succeeded' })))
  expect(calls.every(call => call.changePreview === undefined)).toBe(true)
  const followups = requests.filter(request => request.messages.some(message => message.role === 'tool'))
  expect(followups).toHaveLength(2)
  for (const [round, { messages }] of followups.entries()) {
    const result = JSON.parse(String(messages.filter(message => message.role === 'tool').at(-1)!.content))
    expect(result).toMatchObject({ imageCount: 2, surfaces: [{ width: 640, overflowPixels: 0 }, { width: 320, overflowPixels: round === 0 ? 180 : 0 }] })
    const attachment = messages.filter(message => Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')).at(-1)!
    const images = (attachment.content as { type: string; image_url?: { url: string } }[]).filter(part => part.type === 'image_url')
    expect(images).toHaveLength(2)
    const urls = images.map(({ image_url }) => {
      expect(image_url?.url).toMatch(/^data:image\/png;base64,/u)
      return image_url!.url
    })
    const screenshots = await app.evaluate(({ nativeImage }, urls) => urls.map(url => {
      const image = nativeImage.createFromDataURL(url)
      const bitmap = image.toBitmap()
      let red = 0, blue = 0
      for (let i = 0; i < bitmap.length; i += 4) {
        if (bitmap[i + 3] !== 255) continue
        if (bitmap[i + 2] > 200 && bitmap[i + 1] < 50 && bitmap[i] < 100) red++
        if (bitmap[i + 2] < 80 && bitmap[i + 1] > 100 && bitmap[i + 1] < 160 && bitmap[i] > 180) blue++
      }
      return { ...image.getSize(), red, blue }
    }), urls)
    expect(screenshots[0].width).toBe(screenshots[1].width * 2)
    for (const [index, screenshot] of screenshots.entries()) {
      const { width, visibleHeight } = result.surfaces[index]
      expect(screenshot.height * width / screenshot.width, `${width}px 预览的截图高度`).toBeGreaterThanOrEqual(48)
      const marker = index === 0 ? 'red' : 'blue'
      expect(screenshot[marker], `${width}px 预览包含对应布局的标记色`).toBeGreaterThan(100)
      expect(visibleHeight).toBeGreaterThanOrEqual(48)
    }
  }
  const last = followups.at(-1)!
  const screenshotPositions = last.messages.flatMap(({ content }, index) => Array.isArray(content) && content.some(part => part.type === 'image_url') ? [index] : [])
  expect(screenshotPositions).toHaveLength(2)
  const sources = after.runs.find(row => row.id === run)?.requests.at(-1)?.sources
  for (const index of screenshotPositions) expect(sources).toContainEqual(expect.objectContaining({ kind: 'tools',
    locations: expect.arrayContaining([{ path: ['messages', index] }]) }))
})

test('配置向导：跨轮修改面板草稿后按预览原样装配，旧版不变，另一会话不能引用', async () => {
  const { id } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const design = { fields: [{ id: 'progress', kind: 'number', label: '进度', min: 0, max: 10, initial: 3, model: false }],
    html: '<strong>工作台</strong><panel-field ref="progress"></panel-field>', css: 'strong { color: red }' }
  const preview = async (session: string, source: object) => {
    const run = await proposeSetting(session, { source: { kind: 'draft', ...source } }, 'preview_status_panel')
    return receipt(await finish(session, run))
  }
  const first = await preview(guide.id, { design })
  expect(first).toMatchObject({ draftId: expect.any(String), imageCount: 0 })
  const css = 'strong { color: blue }', revised = await preview(guide.id, { draftId: first.draftId, patch: { css } })
  expect(revised.draftId).toBeTruthy(); expect(revised.draftId).not.toBe(first.draftId)
  const other = await command({ type: 'session.create', entityId: (await load()).guideEntityId! })
  if (other.kind !== 'session') throw new Error('未建第二段向导单聊')
  expect(await preview(other.id, { draftId: first.draftId })).toMatchObject({ status: 'unavailable' })
  const propose = (draftId: string) => proposeSetting(guide.id, { kind: 'session', target: id, name: '工作台', draftId }, 'assemble_status_panel')
  await propose(first.draftId)
  expect((await waiting(guide.id)).changePreview).toMatchObject({ statusPanel: { design } })
  await decideSetting(guide.id, false)
  expect((await load(id)).statusPanel).toBeNull()
  await propose(revised.draftId)
  expect((await waiting(guide.id)).changePreview).toMatchObject({ statusPanel: { design: { ...design, css } } })
  const saved = receipt(await decideSetting(guide.id, true)), after = await load(id)
  expect(after.statusPanel?.design).toMatchObject({ ...design, css })
  expect(saved).toMatchObject({ status: 'applied', draftId: revised.draftId, instanceId: after.statusPanel!.instanceId, basedOn: { entityRevision: after.currentEntity!.revision, globalRevision: after.global.revision } })
  const missing = await preview(guide.id, { design: { fields: design.fields, html: design.html } })
  const conflict = await proposeSetting(guide.id, { kind: 'session', target: id, name: '工作台', draftId: missing.draftId, basedOn: saved.basedOn }, 'assemble_status_panel')
  expect(receipt(await finish(guide.id, conflict)).message).toContain('改变已预览草稿')
  expect((await load(id)).statusPanel?.design).toEqual(after.statusPanel!.design)
})

test('配置向导：同一场景会话的另一发言成员不能复用面板草稿', async () => {
  const { entity } = await setup(), guide = (await load()).guideEntityId!
  const peer = (await load()).entities.find(e => e.id === entity.id)!
  const tools = (await load()).entities.find(e => e.id === guide)!.instances.find(i => i.moduleId === 'configuration-tools')!
  await command({ type: 'entity.save', ...peer, instances: [...peer.instances, { ...tools, instanceId: randomUUID() }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const room = await command({ type: 'scene.create', memberIds: [guide, peer.id], name: '设计会议', background: '' })
  if (room.kind !== 'session') throw new Error('没有会话')
  const preview = async (speakerId: string, fields: object) => {
    await edit(room.id, { type: 'session.speaker', speakerId })
    const run = await proposeSetting(room.id, { source: { kind: 'draft', ...fields } }, 'preview_status_panel')
    const done = await finish(room.id, run)
    expect(done.runs.find(r => r.id === run)!.speakerId).toBe(speakerId)
    return receipt(done)
  }
  const { draftId } = await preview(guide, { design: { fields: [], html: '<panel-resources type="image" label="图集"></panel-resources>' } })
  expect(draftId).toBeTruthy()
  expect(await preview(peer.id, { draftId })).toMatchObject({ status: 'unavailable' })
  expect(await preview(guide, { draftId })).toMatchObject({ draftId: expect.any(String) })
})

test('配置向导：追加同名面板后，按实例读取和修改，不替换原来的面板', async () => {
  const { id } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('没有向导会话')
  const target = { kind: 'session', target: id }
  const fields = [{ id: 'day', kind: 'number', min: 1, max: 7, label: '天数', initial: 1, model: false }]
  const assemble = async (options: object) => {
    await proposeSetting(guide.id, { ...target, name: '日历', design: { fields, html: '<p>原版</p>' }, ...options }, 'assemble_status_panel')
    return receipt(await decideSetting(guide.id, true))
  }
  const first = await assemble({}), second = await assemble({ create: true })
  expect(first.instanceId).not.toBe(second.instanceId)
  await proposeSetting(guide.id, target, 'inspect_status_panel')
  const list = receipt(await decideSetting(guide.id, true))
  expect(list.panels).toMatchObject([{ instanceId: first.instanceId }, { instanceId: second.instanceId }])
  await proposeSetting(guide.id, { ...target, instanceId: second.instanceId }, 'inspect_status_panel')
  const { basedOn } = receipt(await decideSetting(guide.id, true))
  await assemble({ instanceId: second.instanceId, basedOn, design: { fields, html: '<p>新版</p>' } })
  expect((await load(id)).statusPanels?.map(p => [p.instanceId, p.design.html])).toEqual([
    [first.instanceId, '<p>原版</p>'], [second.instanceId, '<p>新版</p>'],
  ])
})

test('配置向导：装配时复核共享面板的场景和独立成员，启用指定单聊不改变实体默认开关', async () => {
  const { id } = await setup(), guide = await command({ type: 'guide.open' })
  const peer = await command({ type: 'entity.create', name: '乔', presetId: null })
  if (guide.kind !== 'session' || peer.kind !== 'entity') throw new Error('初始化失败')
  const initial = await load(id), entity = initial.currentEntity!, styleId = randomUUID()
  const fields = [{ id: 'day', kind: 'number' as const, min: 1, max: 7, label: '天数', initial: 1, model: false }]
  const html = '<panel-field ref="day"></panel-field>'
  await command({ type: 'global.save', config: { ...initial.global, statusPanels: [{ id: randomUUID(), fields, styles: [{ id: styleId, name: '日历', html }] }] } })
  const module = initial.modules.find(m => m.moduleId === 'status-panel')!
  const panel = () => ({ instanceId: randomUUID(), moduleId: module.moduleId, name: '日历', configVersion: module.configVersion, config: { styleId }, enabled: true })
  const personal = { ...panel(), enabled: false }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, personal], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const other = await command({ type: 'session.create', entityId: entity.id })
  const room = await command({ type: 'scene.create', name: '编辑室', background: '', memberIds: [entity.id, peer.id], options: {
    instances: [panel()], members: { [peer.id]: { name: '值班员', instances: [panel()] } },
  } })
  if (room.kind !== 'session' || other.kind !== 'session') throw new Error('没有会话')
  await proposeSetting(guide.id, { scope: 'session', target: room.id, memberId: entity.id, capability: 'status-panel', instanceId: personal.instanceId }, 'diagnose_configuration')
  expect(receipt(await decideSetting(guide.id, true)).instances[0]).toMatchObject({ source: 'entity', included: true, active: false, defaultEnabled: false, reasons: [expect.stringContaining('默认停用')] })
  const { global, currentEntity, scenes } = await load(id)
  const propose = () => proposeSetting(guide.id, { kind: 'session', target: id, name: '新日历', design: { fields, html },
    basedOn: { globalRevision: global.revision, entityRevision: currentEntity!.revision } }, 'assemble_status_panel')
  await propose()
  expect((await waiting(guide.id)).changePreview?.text).toMatch(/编辑室.*公共面板.*值班员/)
  await command({ type: 'scene.save', ...scenes.find(s => s.id === room.sceneId)!, name: '改名后的编辑室' })
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ status: 'version_conflict' })
  expect((await load(id)).global.revision).toBe(global.revision)
  await propose()
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ status: 'applied', defaultEnabled: false })
  expect((await load(id)).statusPanel?.name).toBe('新日历')
  expect((await load(other.id)).statusPanel).toBeNull()
})

test('配置向导：极扁的面板截图补足短边，保留原始高度诊断和可见内容', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' },
    maxTokens: 256, temperature: null, capabilities: { imageInput: true } })
  const guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  toolNames = ['preview_status_panel']
  toolArgs = () => ({ source: { kind: 'draft', design: {
    fields: [{ id: 'progress', kind: 'number', label: '进度', min: 0, max: 10, initial: 3, model: false }],
    html: '<div class="line"></div>', css: '.line { height: 1px; background: #eb173d }',
  } } })
  responsePlan = ['tool', 'answer']
  const started = await edit(guide.id, { type: 'send', text: '预览只有一条细线的面板' })
  if (started.kind !== 'run') throw new Error('未开始预览')
  await finish(guide.id, started.id)
  const messages = requests.find(request => request.messages.some(m => m.role === 'tool'))!.messages
  const result = JSON.parse(String(messages.find(m => m.role === 'tool')!.content))
  expect(result.surfaces).toMatchObject([640, 320].map(width => ({ width, height: 1, visibleHeight: 1, overflowPixels: 0 })))
  const parts = messages.at(-1)!.content as { image_url?: { url: string } }[]
  const urls = parts.flatMap(part => part.image_url ? [part.image_url.url] : [])
  expect(urls).toHaveLength(2)
  const screenshots = await app.evaluate(({ nativeImage }, urls) => urls.map(url => {
    const image = nativeImage.createFromDataURL(url), { width, height } = image.getSize()
    const pixels = image.toBitmap()
    let redRows = 0
    for (let y = 0; y < height; y++) {
      const i = (y * width + Math.floor(width / 2)) * 4
      if (pixels[i + 2] > 200 && pixels[i + 1] < 50 && pixels[i] < 100) redRows++
    }
    return { width, height, redRows }
  }), urls)
  expect(screenshots[0].width).toBe(screenshots[1].width * 2)
  for (const { width, height, redRows } of screenshots) {
    expect(height, `${width} 像素宽的预览图不能超过 200:1`).toBe(Math.ceil(width / 200))
    expect(redRows).toBeGreaterThan(0)
    expect(redRows).toBeLessThan(height)
  }
})

test('配置向导：可审批装配交互审稿面板，配置与会话动作互不覆盖', async () => {
  const { entity, id } = await setup(), guide = await command({ type: 'guide.open' })
  if (guide.kind !== 'session') throw new Error('未打开向导')
  const { html, css: appearance, ...behavior } = JSON.parse(await readFile(resolve('examples/status-panels/审稿工作台.json'), 'utf8'))
  const schemaRun = await proposeSetting(guide.id, { scope: 'global', path: ['statusPanels'], mode: 'schema' }, 'inspect_app_settings')
  const schema = await finish(guide.id, schemaRun)
  expect(schema.toolCalls.at(-1)).toMatchObject({ status: 'succeeded', result: expect.stringContaining('contextRules') })
  expect(schema.toolGrants).toEqual([])
  const format = JSON.parse(JSON.parse(schema.toolCalls.at(-1)!.result).content[0].text)
  expect(format.items.properties.styles.items.properties.html).toMatchObject({ type: 'string' })
  const invalid = await proposeSetting(guide.id, { scope: 'global', edits: [{ op: 'append', path: ['statusPanels'], value: {
    id: '$new:审稿字段组', ...behavior, styles: [{ id: '$new:审稿样式', name: '过时写法', html: '<script></script>' }],
  } }] })
  const rejected = await finish(guide.id, invalid)
  expect(rejected.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('不支持此标签') })
  expect(rejected.global.statusPanels ?? []).toEqual([])
  await proposeSetting(guide.id, { scope: 'global', edits: [{ op: 'append', path: ['statusPanels'], value: {
    id: '$new:审稿字段组', ...behavior, styles: [{ id: '$new:审稿样式', name: '审稿工作台', html, css: appearance }],
  } }] })
  const style = (await decideSetting(guide.id, true)).global.statusPanels![0].styles[0]
  const module = (await load()).modules.find(({ moduleId }) => moduleId === 'status-panel')!
  await proposeSetting(guide.id, { scope: 'entity', target: entity.id, edits: [{ op: 'append', path: ['instances'], value: {
    instanceId: '$new:审稿模块', moduleId: module.moduleId, configVersion: module.configVersion, name: module.name, enabled: true,
    config: { styleId: style.id, initialValues: { draft: 3 } },
  } }] })
  await decideSetting(guide.id, true)
  const instanceId = (await load(id)).currentEntity!.instances.find(({ moduleId }) => moduleId === 'status-panel')!.instanceId
  expect((await load(id)).statusPanel).toBeNull()
  await proposeSetting(guide.id, { target: id, action: 'module.include', fields: { instanceId } }, 'adjust_session_option')
  await decideSetting(guide.id, true)
  const before = (await load(id)).statusPanel!
  expect(before.values).toMatchObject({ draft: 3, stage: '讨论结构' })
  const linked = (await load(id)).currentEntity!, visualId = randomUUID()
  const ref = { source: { $instance: instanceId }, key: `${before.groupId}:stage` }
  linked.instances.push({ instanceId: visualId, name: '工作阶段', moduleId: 'visual-link', configVersion: 1, enabled: true, config: {
    design: { scenes: [], rules: [{ name: '润色', when: [{ ref, op: 'eq', value: '逐段润色' }], set: { effect: 'snow', palette: { accent: '#356e92' } } }] },
  } })
  await command({ type: 'entity.save', ...linked, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await edit(id, { type: 'module.include', instanceId: visualId })
  expect((await load(id)).visuals?.look).toEqual({})
  await page.reload(); await openSession(page, '工具验收会话')
  const panel = page.getByRole('region', { name: '初始状态面板', exact: true })
  await panel.frameLocator('iframe').getByRole('button', { name: '开始逐段润色', exact: true }).click()
  await panel.getByText('最近动作 · 开始逐段润色', { exact: true }).click()
  await expect(panel.getByText('审稿阶段：讨论结构 → 逐段润色', { exact: false })).toBeVisible()
  const preview = await page.evaluate(async (id) => {
    const { session } = await window.chatsupiChat.load(id)
    return window.chatsupiChat.previewInput({ type: 'generate', sessionId: id, version: session!.version })
  }, id)
  expect(preview.ok && JSON.stringify(preview.messages)).toContain('只审阅用户当前给出的段落')
  expect((await load(id)).statusPanel?.values).toMatchObject({ draft: 3, stage: '逐段润色' })
  const preStyle = await load(id)
  expect(preStyle.visuals?.look).toEqual({ effect: 'snow', palette: { accent: '#356e92' } })
  await expect(page.locator('.session-body > .visual-effect')).toHaveAttribute('data-effect', 'snow')
  expect(preStyle.currentEntity!.instances.find(i => i.instanceId === instanceId)?.config).toEqual({ styleId: style.id, initialValues: { draft: 3 } })
  await proposeSetting(guide.id, { source: { kind: 'session', target: id } }, 'preview_status_panel')
  const readPreview = await waiting(guide.id)
  expect(readPreview.scope).toContain('不读会话状态或绑定资料')
  const textOnly = (await decideSetting(guide.id, true)).toolCalls.at(-1)!
  expect(textOnly.status).toBe('succeeded')
  expect(JSON.parse(textOnly.result).content).toEqual([{ type: 'text', text: expect.stringContaining('没有发送截图') }])
  expect(JSON.parse(JSON.parse(textOnly.result).content[0].text)).toMatchObject({ imageCount: 0, surfaces: [{ width: 640 }, { width: 320 }] })
  expect(JSON.stringify(requests.at(-1))).not.toContain('data:image/png')
  expect((await load(id)).session).toEqual(preStyle.session)
  expect((await load(id)).statusPanel?.values).toEqual(preStyle.statusPanel?.values)
  await proposeSetting(guide.id, { kind: 'session', target: id }, 'inspect_status_panel')
  const result = (await decideSetting(guide.id, true)).toolCalls.at(-1)!.result
  const { htmlPath, cssPath } = JSON.parse(JSON.parse(result).content[0].text)
  const css = '[data-layout-root] { display: grid; gap: 12px }'
  const nextHtml = `<details open><summary>审稿工作台</summary>${html}</details>`
  await proposeSetting(guide.id, { scope: 'global', edits: [setField(htmlPath, nextHtml), setField(cssPath, css)] })
  expect((await waiting(guide.id)).changePreview).toMatchObject({ text: expect.stringContaining('使用这款样式的所有面板') })
  await decideSetting(guide.id, true)
  const styled = await load(id)
  expect(styled.statusPanel!.design).toEqual({ ...preStyle.statusPanel!.design, html: nextHtml, css })
  expect(styled.currentEntity).toEqual(preStyle.currentEntity); expect(styled.session).toEqual(preStyle.session)
  expect(styled.statusPanel!.values).toEqual(preStyle.statusPanel!.values)
})

test('向导可在同一份可试用提案中装配面板，随后兼容扩展在用字段并保留会话值', async () => {
  const { id } = await setup()
  await page.reload(); await openSidebarGuide()
  const initial = await load(id)
  const guideId = initial.sessions.find(session => session.entityId === initial.guideEntityId)!.id
  const firstDesign = {
    fields: [{ id: 'checks', label: '检查项', kind: 'list', initial: ['电源'], model: false }],
    html: '<panel-field ref="checks"></panel-field><panel-content slot="owner" type="text" label="名称"></panel-content>',
    css: '[data-slot="owner"] { opacity: 0.9; }', modelActions: ['chat.send'],
    actions: [{ id: 'schedule', label: '加入线缆检查', event: '把线缆纳入复核。', changes: [{ field: 'checks', append: '线缆' }] }],
  }
  const first = { kind: 'session', target: id, name: '设备交接单', design: firstDesign,
    initialValues: { checks: ['电源'] }, contentBindings: { owner: { source: 'entity', key: 'name' } } }
  const propose = async (args: object) => {
    planSetting(args, 'assemble_status_panel')
    await sendInChat('请装配设备交接单')
    await waiting(guideId)
  }
  const trial = () => page.getByRole('region', { name: '试用待装配面板', exact: true })
  const clickAction = (title: string) => trial().frameLocator('iframe').getByRole('button', { name: title, exact: true }).click()
  const verify = async (label: string, value: string) => {
    await clickAction(label)
    await expect(trial().getByRole('listitem')).toContainText(value)
  }
  await propose(first)
  await verify('加入线缆检查', '电源、线缆')
  await expect(trial().frameLocator('iframe').locator('[data-kind="actions"]').getByRole('button', { name: '加入线缆检查' })).toBeVisible()
  await clickAction('查看详情')
  await expect(trial().frameLocator('iframe').getByRole('status').filter({ hasText: '试用点击' })).toHaveText('试用点击：查看详情。未执行。')
  expect((await load(id)).statusPanel).toBeNull()
  await page.getByRole('button', { name: '拒绝调用', exact: true }).click()
  const denied = await waitingAfterDecision(guideId)
  expect(denied.toolCalls.at(-1)?.status).toBe('denied')
  expect((await load(id)).global.revision).toBe(initial.global.revision)

  await propose(first)
  await verify('加入线缆检查', '电源、线缆')
  await page.getByRole('button', { name: '应用本次修改', exact: true }).click()
  await waitingAfterDecision(guideId)
  const saved = await load(id)
  const original = saved.statusPanel!
  expect(original.values).toEqual({ checks: ['电源'] })
  expect(saved.global.revision).toBe(initial.global.revision + 1)
  await edit(id, { type: 'status.action', instanceId: original.instanceId, groupId: original.groupId, actionId: 'schedule',
    entityRevision: original.entityRevision, globalRevision: saved.global.revision })
  expect((await load(id)).statusPanel?.values).toEqual({ checks: ['电源', '线缆'] })
  await openSession(page, '工具验收会话')
  const live = page.getByRole('region', { name: '初始状态面板', exact: true })
  await live.frameLocator('iframe').getByRole('button', { name: '编辑当前状态' }).click()
  await live.frameLocator('iframe').getByRole('textbox', { name: '检查项' }).fill('电源\n线缆\n铭牌')
  await live.frameLocator('iframe').getByRole('button', { name: '保存状态' }).click()
  await expect(live.frameLocator('iframe').getByText('电源、线缆、铭牌', { exact: true })).toBeVisible()
  await openSidebarGuide()

  await proposeSetting(guideId, { kind: 'session', target: id }, 'inspect_status_panel')
  const read = await decideSetting(guideId, true)
  const result = JSON.parse(read.toolCalls.at(-1)!.result) as { content: { text: string }[] }
  const { basedOn, design, instanceId } = JSON.parse(result.content[0].text)
  expect(instanceId).toBe(original.instanceId)
  expect(design.modelActions).toEqual(['chat.send'])
  const second = { ...first, basedOn, initialValues: {}, contentBindings: {}, design: {
    fields: [...firstDesign.fields, { id: 'handoff', label: '交接阶段', kind: 'choice', choices: ['待复核', '已复核'], initial: '待复核', model: false }],
    html: `${firstDesign.html}<panel-field ref="handoff" view="badge"></panel-field>`,
    actions: [...firstDesign.actions, { id: 'confirm', label: '确认复核', event: '实际复核完成。', changes: [{ field: 'handoff', value: '已复核' }] }],
  } }
  await propose(second)
  await expect(trial().frameLocator('iframe').getByText('电源、线缆、铭牌', { exact: true })).toBeVisible()
  await verify('确认复核', '待复核 → 已复核')
  await page.getByRole('button', { name: '应用本次修改', exact: true }).click()
  await waitingAfterDecision(guideId)
  const after = await load(id)
  expect(after.statusPanel).toMatchObject({ instanceId: original.instanceId, groupId: original.groupId,
    values: { checks: ['电源', '线缆', '铭牌'], handoff: '待复核' }, design: { modelActions: ['chat.send'] } })
  expect(after.global.statusPanels).toHaveLength(1)
  expect(after.statusPanel?.design.css).toBe(firstDesign.css)
  expect(after.currentEntity!.instances.find(i => i.instanceId === instanceId)?.config).toMatchObject({ initialValues: first.initialValues, contentBindings: first.contentBindings })
  await expect(page.getByRole('button', { name: '应用本次修改', exact: true })).toHaveCount(0)

  const clear = { ...second, basedOn: { globalRevision: after.global.revision, entityRevision: after.currentEntity!.revision }, design: { ...second.design, actions: [], modelActions: [], css: '' } }
  await propose(clear); await decideSetting(guideId, true)
  expect((await load(id)).statusPanel?.design).toMatchObject({ actions: [], modelActions: [], css: '' })
  const remove = (field: string, key: string) => ({ op: 'remove', path: ['instances', instanceId, 'config', field, key] })
  await proposeSetting(guideId, { scope: 'entity', target: after.currentEntity!.id, edits: [remove('contentBindings', 'owner'), remove('initialValues', 'checks')] })
  await decideSetting(guideId, true)
  const unbound = await load(id)
  expect(unbound.currentEntity!.instances.find(i => i.instanceId === instanceId)?.config).toMatchObject({ initialValues: {}, contentBindings: {} })
  expect(unbound.statusPanel?.values.checks).toEqual(['电源', '线缆', '铭牌'])

  async function waitingAfterDecision(guideId: string) {
    await expect.poll(async () => (await load(guideId)).active.some(({ sessionId }) => sessionId === guideId)).toBe(false)
    return load(guideId)
  }
})

test('配置向导：已有旧布局会报告修复入口，不会另建面板替换', async () => {
  const { id } = await setup()
  const initial = await load(id), entity = initial.currentEntity!
  const styleId = randomUUID(), groupId = randomUUID()
  const design = { fields: [], html: '<panel-resources type="image" label="工作台图片"></panel-resources>' }
  await command({ type: 'global.save', config: { ...initial.global, statusPanels: [{ id: groupId, fields: [],
    styles: [{ id: styleId, name: '旧工作台', html: design.html }] }] } })
  const module = initial.modules.find(({ moduleId }) => moduleId === 'status-panel')!
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, { instanceId: randomUUID(), name: module.name,
    moduleId: module.moduleId, configVersion: module.configVersion, enabled: true, config: { styleId } }], confirmedRemovedIds: [], confirmedSessionIds: [] })
  const global = (await load(id)).global
  await app.close()
  const oldLayout = [{ kind: 'resources', valueType: 'image', label: '工作台图片' }]
  delete global.statusPanels![0].styles[0].html
  global.statusPanels![0].styles[0].layout = oldLayout
  await writeFile(join(profile, 'config', 'global', 'config.json'), JSON.stringify(global))
  await launch()
  const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  await proposeSetting(guide.id, { kind: 'entity', target: entity.id }, 'inspect_status_panel')
  const read = await decideSetting(guide.id, true)
  const matter = JSON.parse(JSON.parse(read.toolCalls.at(-1)!.result).content[0].text)
  expect(matter).toMatchObject({ design: null, issue: expect.stringContaining('请先在状态面板库手动修复') })
  expect(matter).not.toHaveProperty('cssPath')
  const run = await proposeSetting(guide.id, { kind: 'entity', target: entity.id, name: '替代工作台', design, basedOn: matter.basedOn }, 'assemble_status_panel')
  const rejected = await finish(guide.id, run)
  expect(rejected.toolCalls.at(-1)).toMatchObject({ status: 'failed', result: expect.stringContaining('请先在状态面板库手动修复') })
  expect(rejected.global.statusPanels).toEqual(global.statusPanels)
  expect(rejected.entities.find(e => e.id === entity.id)?.instances.find(i => i.moduleId === module.moduleId)?.config).toEqual({ styleId })
})


test('通用设置：按字段读取，不暴露其他内容，拒绝身份、凭据和授权命令', async () => {
  const { id: direct } = await setup(), guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  await edit(direct, { type: 'message.insert', role: 'user', text: '不属于配置的私有文本-4379' })
  const global = (await load()).global, persona = { id: randomUUID(), name: '仅供查询的名称', description: '不在本次查询范围的背景-7790' }
  await command({ type: 'global.save', config: { ...global, personas: [...global.personas, persona] } })
  await proposeSetting(guide.id, { scope: 'global', path: ['personas',persona.id,'name'], mode: 'value' }, 'inspect_app_settings')
  const read = await decideSetting(guide.id, true); expect(read.toolCalls.at(-1)?.result).toContain(persona.name); expect(JSON.stringify(requests)).not.toContain(persona.description)
  const schemaRun = await proposeSetting(guide.id, { scope: 'session', path: ['actions','module.state'], mode: 'schema' }, 'inspect_app_settings')
  const schema = await finish(guide.id, schemaRun); expect(schema.toolCalls.at(-1)?.result).toContain('instanceId'); expect(JSON.stringify(requests)).not.toContain('不属于配置的私有文本-4379')
  for (const args of [{ scope: 'global', edits: [setField(['revision'], 99)] }, { scope: 'global', edits: [setField(['connections','0','key'], 'invalid')] }, { scope: 'session', target: direct, edits: [setField(['toolGrants'], [])] }]) {
    const run = await proposeSetting(guide.id, args), result = await finish(guide.id, run)
    expect(result.toolCalls.at(-1)?.status).toBe('failed'); expect(result.toolCalls.at(-1)?.changePreview).toBeUndefined()
  }
  expect((await load()).global.revision).toBe(global.revision + 1); expect((await load(direct)).toolGrants).toEqual([])
})

test('通用设置：记住实体的读取范围，重启后换字段不重审，换对象或写入仍需批准', async () => {
  const { entity } = await setup(), duplicate = await command({ type: 'entity.create', name: entity.name, presetId: null })
  if (duplicate.kind !== 'entity') throw new Error('未创建同名实体')
  await page.reload(); await openSidebarGuide()
  const catalog = await load(), id = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const query = (target: string, path: string[]) => proposeSetting(id, { scope: 'entity', target, path, mode: 'value' }, 'inspect_app_settings')
  planSetting({ scope: 'entity', target: entity.name, path: ['name'], mode: 'value' }, 'inspect_app_settings')
  await sendInChat('查看同名实体的名称')
  const select = await waiting(id), first = select.runId
  expect(select.targetChoices?.map(t => t.id)).toEqual(expect.arrayContaining([entity.id, duplicate.id]))
  await command({ type: 'tool.approve', sessionId: id, runId: first, callId: select.callId, approvalId: select.approval!.id, targetChoice: entity.id, decision: 'once' })
  await page.getByRole('button', { name: `本会话允许读取实体：${entity.name}（${entity.id.slice(-8)}）的全部可读配置`, exact: true }).click()
  const approved = await finish(id, first)
  expect(approved.toolCalls.at(-1)?.status).toBe('succeeded')
  expect(approved.toolGrants).toHaveLength(1)

  await app.close(); await launch(); await openSidebarGuide()
  const renamed = '改名后仍为同一实体'
  await command({ type: 'entity.save', ...approved.entities.find(e => e.id === entity.id)!, name: renamed, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const second = await query(entity.id, ['instances', entity.instances.at(-1)!.instanceId, 'name'])
  expect((await finish(id, second)).toolCalls.at(-1)).toMatchObject({ status: 'succeeded', result: expect.stringContaining('测试文件工具') })
  const other = await query(duplicate.id, ['name'])
  expect(await waiting(id)).toMatchObject({ runId: other, args: { target: duplicate.id } })
  expect((await decideSetting(id, false)).toolCalls.at(-1)?.status).toBe('denied')

  const write = await proposeSetting(id, { scope: 'entity', target: entity.id, edits: [setField(['name'], '不应自动改名')] })
  expect(await waiting(id)).toMatchObject({ runId: write, changePreview: { kind: 'configuration' } })
  await decideSetting(id, false)
  expect((await load()).entities.find(e => e.id === entity.id)?.name).toBe(renamed)

  const { id: grantId } = approved.toolGrants[0]
  await command({ type: 'tool.revoke', sessionId: id, grantId })
  const afterRevoke = await query(entity.id, ['name'])
  expect((await waiting(id)).runId).toBe(afterRevoke)
  await decideSetting(id, false)
})

test('通用设置：全局读取授权只放行一个配置分组，列出单个字段仍会披露内容', async () => {
  await setup(); const guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const id = guide.id, global = (await load()).global
  const persona = { id: randomUUID(), name: '查询用人设', description: '列举模式也会返回的私有正文-9351' }
  await command({ type: 'global.save', config: { ...global, personas: [...global.personas, persona] } })
  const query = (path: string[], mode: 'list' | 'value') => proposeSetting(id, { scope: 'global', path, mode }, 'inspect_app_settings')
  const first = await query(['personas', persona.id, 'description'], 'list'), call = await waiting(id)
  expect(JSON.stringify(requests)).not.toContain(persona.description)
  await command({ type: 'tool.approve', sessionId: id, runId: first, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'all' } })
  expect((await finish(id, first)).toolCalls.at(-1)?.result).toContain(persona.description)
  const second = await query(['personas', persona.id, 'name'], 'value')
  expect((await finish(id, second)).toolCalls.at(-1)).toMatchObject({ status: 'succeeded', result: expect.stringContaining(persona.name) })
  const other = await query(['connections'], 'list')
  expect(await waiting(id)).toMatchObject({ runId: other, approval: { options: expect.arrayContaining([expect.objectContaining({ label: '本会话允许读取全局设置中的「connections」的全部可读配置' })]) } })
  await decideSetting(id, false)
  const catalog = await proposeSetting(id, { scope: 'catalog', path: ['entity'], mode: 'list' }, 'inspect_app_settings')
  expect((await waiting(id)).runId).toBe(catalog)
  await decideSetting(id, false)
})

test('通用设置：删除模型绑定替代模型与受影响会话，范围变化后必须重新确认', async () => {
  const { id, entity } = await setup(), guide = await command({ type: 'guide.open' }); if (guide.kind !== 'session') throw new Error('未打开向导')
  const global = (await load()).global, replacement = global.defaultModelProfileId
  const victim = { ...global.models.find(m => m.id === replacement)!, id: randomUUID(), name: '即将移除的配置' }
  await command({ type: 'global.save', config: { ...global, models: [...global.models,victim] } }); await edit(id, { type: 'session.model', modelProfileId: victim.id })
  const args = { scope: 'global', replacementModelId: replacement, edits: [{ op: 'remove', path: ['models',victim.id] }] }
  await proposeSetting(guide.id, args); const first = await waiting(guide.id)
  expect(first.changePreview).toMatchObject({ text: expect.stringContaining(id) })
  const other = await command({ type: 'session.create', entityId: entity.id }); if (other.kind !== 'session') throw new Error('未创建会话')
  await edit(other.id, { type: 'session.model', modelProfileId: victim.id })
  expect(receipt(await decideSetting(guide.id, true))).toMatchObject({ status: 'version_conflict' })
  expect((await load(id)).session!.settings.modelProfileId).toBe(victim.id)
  await proposeSetting(guide.id, args); expect((await waiting(guide.id)).changePreview).toMatchObject({ text: expect.stringContaining(other.id) })
  const done = await decideSetting(guide.id, true); expect(done.global.models.some(m => m.id === victim.id)).toBe(false)
  expect(done.sessions.filter(s => [id,other.id].includes(s.id)).map(s => s.modelProfileId)).toEqual([replacement,replacement])
})

test('通用设置：新连接使用新身份，搜索密钥只提供本机输入入口', async () => {
  await setup(); await page.reload(); await openSidebarGuide()
  const catalog = await load(), id = catalog.sessions.find(s => s.entityId === catalog.guideEntityId)!.id
  const append = (newId: string) => ({ scope: 'global', edits: [{ op: 'append', path: ['connections'], value: { id: newId, name: '新的未鉴权连接', kind: 'openai-compatible', baseUrl: endpoint, authMode: 'none' } }] })
  const refused = await proposeSetting(id, append(randomUUID())); expect((await finish(id, refused)).toolCalls.at(-1)?.result).toContain('生成新 ID')
  await proposeSetting(id, append('$new:连接')); expect((await decideSetting(id,true)).global.connections.at(-1)?.name).toBe('新的未鉴权连接')
  const linkRun = await proposeSetting(id, { page: 'search-credentials' }, 'show_local_settings')
  expect((await finish(id, linkRun)).toolCalls.at(-1)?.status).toBe('succeeded')
  await page.getByRole('button', { name: /打开「网络工具」/ }).click(); await expect(page.getByRole('dialog', { name: '全局设置' })).toContainText('Tavily')
  expect((await load()).searchCredentials).toEqual({ tavily: false, exa: false })
})

test('配置向导：已有会话跟随实体默认规则，显式会话覆盖保留', async () => {
  const { id: following, entity } = await setup()
  const local = await command({ type: 'session.create', entityId: entity.id }), guide = await command({ type: 'guide.open' })
  if (local.kind !== 'session' || guide.kind !== 'session') throw new Error('未建会话')
  const entry = (await load(local.id)).session!.context.entries.find(e => e.source.kind === 'module' && e.source.instanceId === entity.instances[0].instanceId)!
  await edit(local.id, { type: 'entry.save', entryId: entry.id, enabled: true, mode: entry.mode, override: '这段会话只校对标点。' })
  toolNames = ['set_entity_instruction']; toolArgs = () => ({ target: entity.name, text: '逐章列出叙事矛盾。' }); responsePlan = ['tool', 'answer']
  await edit(guide.id, { type: 'send', text: '改默认规则' })
  const c = await waiting(guide.id)
  expect(c.targetChoices).toBeUndefined()
  await command({ type: 'tool.approve', sessionId: guide.id, runId: c.runId, callId: c.callId, approvalId: c.approval!.id, decision: 'once' }); await finish(guide.id, c.runId)
  const compiled = async (id: string) => page.evaluate(async id => {
    const { session } = await window.chatsupiChat.load(id)
    const input = await window.chatsupiChat.previewInput({ type: 'send', text: '开始', sessionId: id, version: session!.version })
    if (!input.ok) throw new Error(input.error)
    return JSON.stringify(input.messages)
  }, id)
  expect(await compiled(following)).toContain('逐章列出叙事矛盾。')
  const overridden = await compiled(local.id); expect(overridden).toContain('这段会话只校对标点。'); expect(overridden).not.toContain('逐章列出叙事矛盾。')
})

async function memoryPair() {
  const { id: a, entity } = await setup()
  const descriptor = (await load()).modules.find((item) => item.moduleId === 'memory')!
  const seed = { key: 'plan', title: '约定', summary: '约定摘要', content: '仅按需正文', mode: 'on-demand' as const, enabled: true }
  const [local, shared] = descriptor.starts!.map((start) => ({ instanceId: randomUUID(), moduleId: descriptor.moduleId, name: '同名记忆本', configVersion: 1, enabled: true, config: { ...start.config, initial: [seed] } }))
  const latest = (await load()).entities.find((item) => item.id === entity.id)!
  await command({ type: 'entity.save', ...latest, instances: [...latest.instances, local, shared], confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect((await load(a)).memoryBooks).toEqual([])
  for (const instance of [local, shared]) await edit(a, { type: 'module.include', instanceId: instance.instanceId })
  const b = await command({ type: 'session.create', entityId: entity.id, title: '会话 B' }); if (b.kind !== 'session') throw new Error('会话创建失败')
  return { a, b: b.id, local: local.instanceId, shared: shared.instanceId, seed, entityId: entity.id }
}

test('记忆本：单工具路由、范围授权、跨会话运行互斥和只读并行', async () => {
  const { a, b, local, shared, seed } = await memoryPair()
  const run = async (id: string) => { const result = await edit(id, { type: 'send', text: '更新约定' }); if (result.kind !== 'run') throw new Error('运行创建失败'); return result.id }
  toolNames = ['memory']; toolArgs = () => ({ operation: 'upsert', book: shared, key: seed.key, content: '新约定' }); responsePlan = ['tool', 'answer', 'answer']
  const runA = await run(a), call = await waiting(a)
  expect(call.tool).toMatchObject({ name: 'memory', instanceId: shared, toolId: 'upsert' }); expect(call.scope).toContain('跨会话共享')
  const first = JSON.stringify(requests[0]); expect(first).toContain('约定摘要'); expect(first).not.toContain('仅按需正文')
  expect((await load(a)).tools.filter((tool) => tool.name === 'memory')).toHaveLength(1)
  await expect(run(b)).rejects.toThrow('设为只读')
  await expect(edit(b, { type: 'memory.delete', instanceId: shared, revision: 1, key: seed.key })).rejects.toThrow('等待运行结束')
  await edit(b, { type: 'memory.delete', instanceId: local, revision: 1, key: seed.key })
  await edit(b, { type: 'memory.read-only', instanceId: shared, readOnly: true })
  await finish(b, await run(b))
  await command({ type: 'tool.approve', sessionId: a, runId: runA, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'all' } })
  const done = await finish(a, runA)
  expect(done.toolGrants).toMatchObject([{ instanceId: shared }]); expect(done.memoryBooks.find((book) => book.instanceId === local)!.entries).toEqual([seed]); expect(done.toolCalls[0].result).toContain('新约定')
  const other = await load(b); expect(other.memoryBooks.find((book) => book.instanceId === shared)!.entries[0]).toEqual({ ...seed, content: '新约定' }); expect(other.memoryBooks.find((book) => book.instanceId === local)!.entries).toEqual([])
  expect(other.toolGrants).toEqual([]); expect(other.memoryBooks.every((book) => book.lockedBy === null)).toBe(true)
  toolArgs = () => ({ operation: 'delete', book: shared, key: seed.key }); responsePlan = ['tool']
  const runDelete = await run(a), pending = await waiting(a); expect(pending.tool?.toolId).toBe('delete')
  await command({ type: 'stop', sessionId: a, runId: runDelete }); await finish(a, runDelete)
  await expect(edit(b, { type: 'memory.delete', instanceId: shared, revision: 1, key: seed.key })).rejects.toThrow('记忆本已更新')
  responsePlan = ['tool', 'answer']; toolArgs = () => ({ operation: 'read', book: shared, keys: [seed.key] })
  const readRun = await run(a), readCall = await waiting(a); expect(readCall.tool?.toolId).toBe('read')
  await command({ type: 'tool.approve', sessionId: a, runId: readRun, callId: readCall.callId, approvalId: readCall.approval!.id, decision: 'once' }); const readState = await finish(a, readRun)
  expect(readState.runs[0].requests.at(-1)!.payloadJson).toContain('新约定'); expect(readState.toolGroups.some((group) => group.messages.some((m) => m.role === 'toolResult' && m.toolCallId === readCall.callId) && group.enabled)).toBe(true)
})

test('记忆本：只读阻止已授权的写入，取消只读后仍能复用会话授权', async () => {
  const { a, local, seed } = await memoryPair()
  const write = async (content: string) => {
    toolNames = ['memory']; responsePlan = ['tool', 'answer']
    toolArgs = () => ({ operation: 'upsert', book: local, key: seed.key, content })
    const run = await edit(a, { type: 'send', text: '更新阅读进度' })
    if (run.kind !== 'run') throw new Error('未启动运行')
    return run.id
  }
  const first = await write('第 2 页'), call = await waiting(a)
  await command({ type: 'tool.approve', sessionId: a, runId: first, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'all' } })
  const [grant] = (await finish(a, first)).toolGrants
  await edit(a, { type: 'memory.read-only', instanceId: local, readOnly: true })
  const blocked = await finish(a, await write('第 3 页'))
  expect(blocked.memoryBooks.find(book => book.instanceId === local)!.entries[0].content).toBe('第 2 页')
  await edit(a, { type: 'memory.read-only', instanceId: local, readOnly: false })
  const resumed = await finish(a, await write('第 4 页'))
  expect(resumed.toolCalls.at(-1)?.authorization).toMatchObject({ source: 'reused', grant })
  expect(resumed.memoryBooks.find(book => book.instanceId === local)!.entries[0].content).toBe('第 4 页')
})

test('记忆本：拒绝歧义目标，唯一目标自动路由，不允许覆盖已停用的条目', async () => {
  const { a, b, shared, seed } = await memoryPair()
  toolNames = ['memory']; toolArgs = () => ({ operation: 'upsert', key: seed.key, content: '未授权内容' }); responsePlan = ['tool', 'answer']
  const denied = await edit(a, { type: 'send', text: '更新' }); if (denied.kind !== 'run') throw new Error('未启动运行')
  const deniedState = await finish(a, denied.id); expect(deniedState.toolCalls[0].status).toBe('denied'); expect(deniedState.memoryBooks.every((book) => book.entries[0].content === seed.content)).toBe(true)
  await edit(b, { type: 'memory.read-only', instanceId: shared, readOnly: true })
  const local = (await load(b)).memoryBooks.find((book) => book.scope === 'session')!
  await edit(b, { type: 'memory.save', instanceId: local.instanceId, revision: local.revision, create: false, entry: { ...seed, enabled: false } })
  responsePlan = ['tool', 'answer']; const blocked = await edit(b, { type: 'send', text: '更新' }); if (blocked.kind !== 'run') throw new Error('未启动运行')
  const call = await waiting(b); expect(call.tool?.instanceId).toBe(local.instanceId)
  await command({ type: 'tool.approve', sessionId: b, runId: blocked.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' }); const done = await finish(b, blocked.id)
  expect(done.toolCalls[0]).toMatchObject({ status: 'failed', result: expect.stringContaining('已停用条目，不能覆盖') }); expect(done.memoryBooks.find((book) => book.scope === 'session')!.entries).toEqual([{ ...seed, enabled: false }])
  expect(done.runs[0].requests[0].sources?.some((source) => source.origin.includes('当前实体跨会话共享') && source.locations.length)).toBe(true)
})

test('记忆本：空本同轮写入后可指定 book 读取，省略 book 仍选择原先唯一的可读本', async () => {
  const { a, local, shared, seed } = await memoryPair()
  const old = (await load(a)).memoryBooks.find(book => book.instanceId === local)!
  await edit(a, { type: 'memory.delete', instanceId: local, revision: old.revision, key: seed.key })
  const content = '写入开始时为空的会话本'
  toolNames = ['memory']; toolArgs = () => ({ operation: 'upsert', book: local, key: seed.key, content })
  responsePlan = ['tool', 'tool', 'tool', 'answer']
  const first = await edit(a, { type: 'send', text: '更新会话笔记并分别读取两本' }); if (first.kind !== 'run') throw new Error('未启动运行')
  const approve = async (instanceId: string, operation: string) => {
    const call = await waiting(a)
    expect(call.tool).toMatchObject({ instanceId, toolId: operation })
    await command({ type: 'tool.approve', sessionId: a, runId: first.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  }
  // 先等本次 upsert 确实由模型发出，再配置下一次模型调用。
  await waiting(a)
  const description = requests[0].tools?.find(t => t.function.name === 'memory')?.function.description
  expect(description).toContain(`book: ${local}｜范围：仅当前会话｜可执行：read, upsert, delete｜本轮开始时为空`)
  expect(description).toContain('新条目默认按需，建议填写 summary')
  toolArgs = () => ({ operation: 'read', book: local, key: seed.key }); await approve(local, 'upsert')
  await waiting(a)
  toolArgs = () => ({ operation: 'read', key: seed.key }); await approve(local, 'read')
  await approve(shared, 'read')
  const done = await finish(a, first.id)
  expect(done.toolCalls.slice(-2)).toMatchObject([
    { status: 'succeeded', result: expect.stringContaining(content) },
    { status: 'succeeded', result: expect.stringContaining(seed.content) },
  ])
  expect(done.memoryBooks.find(book => book.instanceId === local)?.entries).toMatchObject([{ content, mode: 'pinned' }])
})

test('数据表：授权说明具体修改和生效方式，生成中只读，停止后只保留独立登记', async () => {
  const { id } = await setup(null)
  const current = await load(id), entity = current.currentEntity!
  const module = current.modules.find(m => m.moduleId === 'data-table')!, instanceId = randomUUID()
  const config = module.starts!.find(s => s.name === '物品与背包')!.config as import('@chatsupi/core/data-table').TableConfig
  config.initial = [{ name: '药水', quantity: 5 }]
  for (const action of config.actions) action.model = true
  entity.instances.push({ instanceId, moduleId: module.moduleId, configVersion: module.configVersion, name: '随身背包', enabled: true, config })
  await command({type:'entity.save',...entity,confirmedRemovedIds:[],confirmedSessionIds:[]})
  await edit(id,{type:'module.include',instanceId})
  const records = async () => {
    const result = await edit(id,{type:'table.page',instanceId,offset:0,search:'',archived:false})
    if (result.kind!=='table') throw new Error('读取记录失败')
    return result.page.rows
  }
  const [row] = await records()
  const ops = [{action:'use',id:row.id,revision:row.revision,values:{quantity:2}}, {action:'new',values:{name:'钥匙',quantity:1}}]
  batchSize = 2; toolNames = ['data_act']; toolArgs = () => ({table:instanceId,...ops.shift()}); holdAfterTool = true
  await page.reload(); await openSession(page,'工具验收会话'); await sendInChat('整理背包')
  for (const notice of ['数量减少2','随回复采用']) {
    const call = await waiting(id)
    expect(call.approval!.notice).toContain(notice)
    await expect(page.getByText(new RegExp(notice)).first()).toBeVisible()
    await command({type:'tool.approve',sessionId:id,runId:call.runId,callId:call.callId,approvalId:call.approval!.id,decision:'once'})
  }
  await expect.poll(()=>!!releaseModelResponse).toBe(true)
  await page.getByRole('button',{name:'上下文',exact:true}).click()
  await page.getByRole('region',{name:'数据表',exact:true}).locator('summary').first().click()
  await page.getByRole('button',{name:'管理记录'}).click()
  const dialog = page.getByRole('dialog',{name:'随身背包'})
  await expect(dialog.getByText('生成中，仅可查看记录。')).toBeVisible()
  await expect(dialog.getByLabel('数量（必填）')).toHaveValue('3')
  await expect(dialog.getByLabel('数量（必填）')).toBeDisabled()
  await expect(dialog).toHaveCSS('opacity','1')
  await captureWindow(app,test.info().outputPath('table-running.png'))
  await page.keyboard.press('Escape')
  await page.getByRole('button',{name:'停止生成',exact:true}).click()
  await expect.poll(async ()=>(await load(id)).active).toHaveLength(0)
  await app.close(); await launch()
  expect((await records()).map(r=>r.values)).toEqual([{name:'药水',quantity:3}])
})

test('记忆本：侧栏直接编辑、明文来源、重启和移除重装', async () => {
  const { a, b, shared, seed, entityId } = await memoryPair()
  await page.reload(); await openSession(page, '工具验收会话'); await page.getByRole('button', { name: '上下文', exact: true }).click()
  const books = page.getByRole('region', { name: '记忆本', exact: true })
  await books.locator('summary').first().click()
  const card = books.locator('.context-card').filter({ hasText: '当前实体跨会话共享' })
  await card.getByRole('button', { name: '查看与编辑条目' }).click()
  const editor = page.getByRole('dialog', { name: '同名记忆本' }); await expect(editor.getByLabel('条目标识')).toBeDisabled()
  const saveEntry = editor.getByRole('button', { name: '保存条目', exact: true })
  await editor.getByLabel('记忆正文').fill('保留 {{user}} 原文'); await editor.getByLabel('注入方式').selectOption('pinned')
  await captureWindow(app, test.info().outputPath('memory-editor.png'))
  await saveEntry.click()
  await expect(editor.getByRole('status')).toHaveText('条目已保存。')
  await expect(editor.getByLabel('记忆正文')).toHaveValue('保留 {{user}} 原文')
  await editor.getByRole('button', { name: '新增条目', exact: true }).click()
  await editor.getByLabel('条目标识').fill('next-note')
  await editor.getByLabel('标题').fill('下一条')
  await editor.getByLabel('记忆正文').fill('用更新后的记忆本版本继续保存。')
  await saveEntry.click()
  await expect(editor.getByRole('button', { name: /下一条 next-note/ })).toHaveAttribute('aria-pressed', 'true')
  expect((await load(b)).memoryBooks.find((book) => book.instanceId === shared)?.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'next-note', content: '用更新后的记忆本版本继续保存。' }),
  ]))
  await editor.getByLabel('记忆正文').fill('不保存的修改')
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(editor).toBeHidden()
  const other = await load(b); const preview = await page.evaluate((query) => window.chatsupiChat.previewInput(query), { type: 'generate' as const, sessionId: b, version: other.session!.version })
  expect(preview.ok && preview.sources.find((item) => item.content.includes('保留 {{user}} 原文'))).toMatchObject({ kind: 'system', origin: '记忆本 · 当前实体跨会话共享' })
  expect(JSON.stringify((await load()).entities)).not.toContain('保留 {{user}} 原文'); await app.close(); await launch()
  expect((await load(a)).memoryBooks.find((book) => book.instanceId === shared)?.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: seed.key, content: '保留 {{user}} 原文' }),
    expect.objectContaining({ key: 'next-note', content: '用更新后的记忆本版本继续保存。' }),
  ]))
  const entity = (await load()).entities.find((item) => item.id === entityId)!, old = entity.instances.find((instance) => instance.instanceId === shared)!
  const replacement = { ...old, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances.filter((i) => i !== old), replacement], confirmedRemovedIds: [shared], confirmedSessionIds: [a,b] })
  await edit(a, { type: 'module.include', instanceId: replacement.instanceId }); expect((await load(a)).memoryBooks.find((book) => book.instanceId === replacement.instanceId)!.entries).toEqual([seed])
})

test('文件写入：从只读实例开启两项能力，在聊天中逐次批准新建与修改', async () => {
  const { id } = await setup()
  await page.reload(); await openSession(page, '工具验收会话'); await openEntityModules(page)
  await page.getByRole('button', { name: '配置测试文件工具' }).click()
  for (const name of ['新建文本文件', '修改文本文件']) {
    const field = page.getByRole('checkbox', { name, exact: true })
    await expect(field).not.toBeChecked(); await field.check()
  }
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await runWithApproval(id, true)
  const path = '我的旅行笔记.md', target = join(directory, path), content = '# 旅行笔记\n\n我将从南站启程。\n下一站：海边。\n'
  const changes = [{ oldText: '南站', newText: '北站' }, { oldText: '海边', newText: '灯塔' }]
  const pending = async (name: string, args: object, text: string) => {
    toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']; answerText = '本次操作已处理。'
    await page.getByLabel('输入消息').fill(text); await page.getByRole('button', { name: '发送', exact: true }).click()
    const call = await waiting(id)
    return { call, card: page.getByTestId('tool-call').and(page.locator(`[data-run-id="${call.runId}"][data-call-id="${call.callId}"]`)) }
  }
  const creation = await pending('create_file', { path, content }, '把我的旅行计划保存到新笔记。')
  await expect(creation.card.getByLabel('新文件内容')).toHaveText(content)
  await expect(creation.card.getByRole('checkbox')).toHaveCount(0)
  await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(command({ type: 'tool.approve', sessionId: id, runId: creation.call.runId, callId: creation.call.callId, approvalId: creation.call.approval!.id, decision: { duration: 'session', range: 'resource' } })).rejects.toThrow('逐次批准')
  await creation.card.getByRole('button', { name: '创建文件', exact: true }).click()
  const created = await finish(id, creation.call.runId)
  expect(created.toolCalls.at(-1)?.status).toBe('succeeded'); expect(await readFile(target, 'utf8')).toBe(content)
  const proposal = await pending('edit_file', { path, edits: changes }, '把出发站改为北站，目的地改为灯塔。')
  await expect(proposal.card.getByLabel('修改差异')).toContainText('-下一站：海边。')
  await expect(proposal.card.getByLabel('修改差异')).toContainText('+下一站：灯塔。')
  await proposal.card.getByRole('button', { name: '应用本次修改' }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('file-edit-approval.png'))
  holdAfterTool = true
  await proposal.card.getByRole('button', { name: '应用本次修改' }).press('Enter')
  await expect.poll(async () => (await load(id)).toolCalls.at(-1)?.status).toBe('succeeded')
  await page.getByRole('button', { name: '停止生成', exact: true }).click()
  const edited = await finish(id, proposal.call.runId); holdAfterTool = false
  expect(edited.runs.find(run => run.id === proposal.call.runId)?.status).toBe('cancelled')
  expect(await readFile(target, 'utf8')).toBe('# 旅行笔记\n\n我将从北站启程。\n下一站：灯塔。\n')
  expect(edited.toolGrants).toHaveLength(1); expect(edited.toolCalls.at(-1)).toMatchObject({ status: 'succeeded', changePreview: proposal.call.changePreview })
  const denied = await pending('edit_file', { path, edits: [{ oldText: '灯塔', newText: '森林' }] }, '再考虑一下改去森林。')
  await denied.card.getByRole('button', { name: '拒绝调用' }).click()
  expect((await finish(id, denied.call.runId)).toolCalls.at(-1)?.status).toBe('denied'); expect(await readFile(target, 'utf8')).toContain('下一站：灯塔。')
})

test('文件写入：预览失败的具体原因只在本机展示，不发给模型', async () => {
  const { id } = await setup()
  const entity = (await load(id)).currentEntity!
  entity.instances.find(i => i.moduleId === 'file-tools')!.config.edit = true
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  toolNames = ['edit_file']; toolArgs = () => ({ path: 'note.txt', edits: [{ oldText: '不存在的片段', newText: '替换' }] })
  responsePlan = ['tool', 'answer']
  const run = await edit(id, { type: 'send', text: '修改笔记' })
  if (run.kind !== 'run') throw new Error('未开始运行')
  const done = await finish(id, run.id)
  expect(done.toolCalls[0]).toMatchObject({ status: 'failed', localError: expect.stringContaining('原文未匹配') })
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain('请用户在本机核对')
  expect(JSON.stringify(requests)).not.toMatch(/原文未匹配|合成工具资料/)
  expect(await readFile(join(directory, 'note.txt'), 'utf8')).toBe('合成工具资料 TOKEN_E2E_42')
})

test('文件写入：预览后外部修改则保留磁盘版本，差异记录不随文件变化，也不发给模型', async () => {
  const { id, entity: original } = await setup()
  const entity = (await load()).entities.find(item => item.id === original.id)!
  entity.instances.find(item => item.moduleId === 'file-tools')!.config.edit = true
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSession(page, '工具验收会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 720))
  await page.setViewportSize({ width: 480, height: 720 })
  const target = join(directory, 'note.txt')
  await writeFile(target, `正文旧版\n仅供本地审阅的相邻行 ${'x'.repeat(160)}\n`)
  toolNames = ['edit_file']; toolArgs = () => ({ path: 'note.txt', edits: [{ oldText: '正文旧版', newText: '正文新版' }] })
  responsePlan = ['tool', 'answer']; await sendInChat('修改 note.txt 的正文。')
  const call = await waiting(id), card = page.getByTestId('tool-call')
  const diff = card.getByLabel('修改差异')
  await expect(diff).toContainText('仅供本地审阅的相邻行')
  await card.getByRole('button', { name: '应用本次修改' }).scrollIntoViewIfNeeded()
  expect(await diff.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('file-edit-narrow.png'))
  await writeFile(target, '正文旧版\n用户刚写的第二行\n')
  await card.getByRole('button', { name: '应用本次修改' }).click()
  const finished = await finish(id, call.runId)
  expect(finished.toolCalls[0]).toMatchObject({ status: 'failed', changePreview: call.changePreview })
  await expect(card.locator('.error-box')).toContainText('文件自预览后已变更')
  expect(await readFile(target, 'utf8')).toBe('正文旧版\n用户刚写的第二行\n')
  expect(requests).toHaveLength(2); expect(JSON.stringify(requests)).not.toMatch(/仅供本地审阅的相邻行|用户刚写的第二行/)
})

async function commandWorkspace() {
  const { id } = await setup()
  const state = await load(id), entity = state.entities.find(item => item.id === state.session!.entityId)!
  const module = state.modules.find(item => item.moduleId === 'command-line')!
  const instance = { moduleId: module.moduleId, config: module.defaultConfig, configVersion: module.configVersion, name: module.name, enabled: true, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, instance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await edit(id, { type: 'module.include', instanceId: instance.instanceId })
  await page.reload(); await openSession(page, '工具验收会话')
  toolNames = ['run_command']
  return { id, entity }
}

test('实验性自动批准：保存并重启后直接运行命令，保留路径校验和原授权，关闭后恢复询问', async () => {
  const { id } = await commandWorkspace()
  toolNames = ['read_file']
  const before = await runWithApproval(id, true)
  expect(before.toolGrants).toHaveLength(1)
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const experimental = settings.getByRole('button', { name: '实验性', exact: true })
  await experimental.click()
  const label = '自动通过所有工具授权'
  const toggle = settings.getByRole('switch', { name: label })
  await expect(toggle).not.toBeChecked()
  await expect(settings.getByText(/当前系统用户的权限执行任意命令/)).toBeVisible()
  await toggle.press('Space')
  await expect(experimental).toHaveAttribute('title', '实验性（有未保存修改）')
  expect((await load()).global.autoApproveAllTools).toBe(false)
  await settings.getByRole('button', { name: '保存全局设置' }).click()
  await expect(settings).toHaveCount(0)
  await app.close(); await launch(); await openSession(page, '工具验收会话')
  expect((await load()).global.autoApproveAllTools).toBe(true)

  const runCommand = async () => {
    toolNames = ['run_command']; toolArgs = () => ({ command: 'echo CHATSUPI_AUTO_APPROVAL' }); responsePlan = ['tool', 'answer']
    const run = await edit(id, { type: 'send', text: '输出测试标记' }); if (run.kind !== 'run') throw new Error('未开始运行')
    return run.id
  }
  const runId = await runCommand(), done = await finish(id, runId)
  const call = done.toolCalls.at(-1)!
  expect(call).toMatchObject({ status: 'succeeded', authorization: { source: 'experimental-auto' }, result: expect.stringContaining('CHATSUPI_AUTO_APPROVAL') })
  expect(done.toolGrants).toEqual(before.toolGrants)
  const card = page.locator(`[data-run-id="${runId}"][data-call-id="${call.callId}"]`)
  await card.locator('.tool-heading').click()
  await expect(card.getByText('实验性自动批准', { exact: true })).toBeVisible()
  toolNames = ['read_file']; toolArgs = () => ({ path: '../outside.txt' }); responsePlan = ['tool', 'answer']
  const invalid = await edit(id, { type: 'send', text: '尝试读取目录外的文件' }); if (invalid.kind !== 'run') throw new Error('未开始运行')
  const blocked = (await finish(id, invalid.id)).toolCalls.at(-1)!
  expect(blocked).toMatchObject({ status: 'denied', localError: expect.stringContaining('不在授权范围') })
  expect(blocked.authorization).toBeUndefined()

  await openContextTools()
  await page.getByRole('button', { name: '管理实验性设置' }).click()
  const saved = page.getByRole('switch', { name: label })
  await expect(saved).toBeChecked()
  await saved.uncheck()
  await page.getByRole('button', { name: '保存全局设置' }).click()
  await expect(saved).toHaveCount(0)
  const manual = await runCommand(), pending = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: manual, callId: pending.callId, approvalId: pending.approval!.id, decision: 'deny' })
  const final = await finish(id, manual)
  expect(final.toolCalls.at(-1)?.status).toBe('denied')
  expect(final.toolGrants).toEqual(before.toolGrants)
})

test('命令行：运行一次、按轮连续执行、独立工具仍须授权，重新生成不继承', async () => {
  const { id } = await commandWorkspace()
  const scripts = ['node check.cjs --types', 'node check.cjs --test "会话 目录"', 'node check.cjs --diff']
  const audit = join(directory, 'audit.txt')
  await writeFile(join(directory, 'check.cjs'), `const action = process.argv.slice(2).join(' ')
    require('node:fs').appendFileSync('audit.txt', action + '\\n'); console.log('检查：' + action)
    if (action === '--types') { console.error('缺少类型标注'); process.exitCode = 3 }`)
  let index = 0
  toolArgs = name => name === 'read_file' ? fileArgs(name) : { command: scripts[index++] }
  responsePlan = ['tool', 'tool', 'tool', 'answer']; answerText = '检查完成。'
  await page.getByLabel('输入消息').fill('先查类型错误，再运行相关测试并查看差异。'); await page.getByRole('button', { name: '发送', exact: true }).click()
  const first = await waiting(id), card = page.getByTestId('tool-call').filter({ has: page.getByRole('button', { name: '运行一次' }) })
  await expect(card.getByLabel('完整命令')).toHaveText(scripts[0]); await expect(card).toContainText(directory)
  await expect(card).toContainText(process.platform === 'win32' ? 'powershell.exe' : '/bin/sh')
  await expect(card).toContainText('当前系统用户权限'); await expect(card.getByRole('checkbox')).toHaveCount(0)
  for (const range of ['resource', 'all'] as const) await expect(command({ type: 'tool.approve', sessionId: id, runId: first.runId, callId: first.callId, approvalId: first.approval!.id, decision: { duration: 'session', range } })).rejects.toThrow('不支持所选授权范围')
  await expect(readFile(audit)).rejects.toMatchObject({ code: 'ENOENT' })
  await captureWindow(app, test.info().outputPath('command-approval.png'))
  await card.getByRole('button', { name: '运行一次' }).click()
  await expect(card.getByLabel('完整命令')).toHaveText(scripts[1]); expect(await readFile(audit, 'utf8')).toBe('--types\n')
  toolNames = ['run_command', 'read_file']; batchSize = 2
  await card.getByRole('button', { name: '允许本轮命令' }).press('Enter')
  const stop = page.getByRole('button', { name: '收回授权并停止' })
  await expect(stop).toBeVisible()
  await expect(page.getByText('需要你授权执行：读取文本文件', { exact: true })).toBeVisible()
  const read = await waiting(id); expect(read.name).toBe('read_file')
  await expect(command({ type: 'tool.approve', sessionId: id, runId: first.runId, callId: read.callId, approvalId: read.approval!.id, decision: { duration: 'entity', range: 'all' } })).rejects.toThrow('此工具不支持所选授权范围')
  await page.getByRole('button', { name: '拒绝调用', exact: true }).click()
  const done = await finish(id, first.runId)
  expect(done.toolCalls.map(call => [call.status, call.authorization?.source])).toEqual([['failed', 'once'], ['succeeded', 'granted'], ['succeeded', 'reused'], ['denied', 'denied']])
  expect(done.toolGrants).toEqual([]); await expect(stop).toHaveCount(0)
  expect(JSON.stringify(requests[1].messages.filter(message => message.role === 'tool'))).toContain('缺少类型标注')
  const recorded = page.locator(`[data-run-id="${first.runId}"][data-call-id="${first.callId}"]`)
  await expect(recorded.locator('.tool-status')).toHaveText(/^退出码 3 · \d+ ms$/)
  expect(await readFile(audit, 'utf8')).toBe('--types\n--test 会话 目录\n--diff\n')
  toolNames = ['run_command']; batchSize = 1; toolArgs = () => ({ command: 'node check.cjs --fresh' }); responsePlan = ['tool', 'answer']
  const reply = page.getByTestId('chat-message').last()
  await reply.hover()
  await reply.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect(card.getByLabel('完整命令')).toHaveText('node check.cjs --fresh')
  const next = await waiting(id); await card.getByRole('button', { name: '拒绝', exact: true }).click()
  expect((await finish(id, next.runId)).toolCalls.at(-1)?.status).toBe('denied'); expect(await readFile(audit, 'utf8')).not.toContain('--fresh')
})

test('命令行：收回本轮授权并停止进程树，重试重新询问，未选目录不提供工具', async () => {
  const { id, entity } = await commandWorkspace()
  const other = await command({ type: 'session.create', entityId: entity.id, title: '无工作目录' }); if (other.kind !== 'session') throw new Error('没有会话')
  expect((await load(other.id)).tools.find(tool => tool.name === 'run_command')).toMatchObject({ issueAction: 'session-settings', issue: expect.stringContaining('选择工作目录') })
  responsePlan = ['answer']; const noTool = await edit(other.id, { type: 'send', text: '检查可用工具' }); if (noTool.kind !== 'run') throw new Error('没有运行')
  await finish(other.id, noTool.id); expect(JSON.stringify(requests[0].tools ?? [])).not.toContain('run_command')
  await writeFile(join(directory, 'parent.cjs'), "require('node:child_process').spawn(process.execPath, ['worker.cjs'], { stdio: 'inherit' })")
  await writeFile(join(directory, 'worker.cjs'), "require('node:fs').writeFileSync('worker.pid', String(process.pid)); setTimeout(() => {}, 30000)")
  toolArgs = () => ({ command: 'node parent.cjs' }); responsePlan = ['tool']
  await sendInChat('运行项目任务。'); const pending = await waiting(id)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 720)); await page.setViewportSize({ width: 480, height: 720 })
  const allow = page.getByRole('button', { name: '允许本轮命令' }); await allow.scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('command-approval-narrow.png')); await allow.click()
  const path = join(directory, 'worker.pid')
  await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toMatch(/^\d+$/)
  const pid = Number(await readFile(path, 'utf8'))
  await page.getByRole('button', { name: '收回授权并停止' }).click()
  const stopped = await finish(id, pending.runId); expect(stopped.runs[0].status).toBe('cancelled'); expect(stopped.toolCalls[0].status).toBe('unknown')
  await expect.poll(() => { try { process.kill(pid, 0); return 'alive' } catch (error) { return (error as NodeJS.ErrnoException).code } }).toBe('ESRCH')
  expect(stopped.toolGrants).toEqual([]); responsePlan = ['tool', 'answer']; toolArgs = () => ({ command: 'node --version' })
  await page.getByRole('button', { name: '重试', exact: true }).click()
  const retry = await waiting(id)
  await expect(page.getByRole('button', { name: '收回授权并停止' })).toHaveCount(0)
  await page.getByRole('button', { name: '拒绝', exact: true }).click()
  expect((await finish(id, retry.runId)).toolCalls.at(-1)?.status).toBe('denied')
})

test('工具只属于助手回复，授权与完成使用同一卡片，完成后折叠且重启可恢复', async () => {
  const { id } = await setup(); toolText = '我先读取文件，再根据结果回答。'
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id), active = (await load(id)).active[0]
  const owner = page.locator(`[data-reply-id="${active.replyId}"]`)
  await expect(owner.getByTestId('tool-call')).toHaveCount(1)
  await expect(page.getByTestId('chat-message').first().getByTestId('tool-call')).toHaveCount(0)
  await expect(owner).toContainText(toolText)
  await expect(owner.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  await expect(owner.getByTestId('generation-status')).toHaveCount(0)
  await expect(owner.locator('> .message-text')).toHaveText(toolText)
  await expect(owner.getByTestId('step-thinking')).toHaveCount(0)
  await expect(owner.locator('.tool-details')).not.toHaveAttribute('open', '')
  await expect(owner.locator('.tool-details > pre').first()).toBeHidden()
  await expect(owner.getByText(`访问范围：${call.scope}`, { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('tool-approval-owned.png'))
  const card = owner.getByTestId('tool-call')
  await expect(owner.getByTestId('reply-activity')).toHaveCount(0)
  await expect(owner.getByTestId('tool-batch')).toHaveCount(0)
  await card.locator('.tool-heading').click()
  await expect(owner.getByRole('button', { name: '允许这次调用', exact: true })).toBeHidden()
  await card.locator('.tool-heading').press('Enter')
  await expect(owner.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  await owner.getByRole('button', { name: '允许这次调用', exact: true }).click()
  const state = await finish(id, call.runId)
  expect(state.session!.messages.at(-1)!.id).toBe(active.replyId)
  expect(state.runs[0]).toMatchObject({ replyId: active.replyId, outputMessageId: active.replyId })
  expect(state.toolCalls[0].step).toBe(1)
  await expect(owner).toHaveAttribute('data-testid', 'chat-message')
  await expect(page.getByTestId('tool-call')).toHaveCount(1)
  await expect(card.locator('.tool-heading')).toHaveAttribute('aria-expanded', 'false')
  await expect(owner.locator('.activity-status')).toHaveCount(0)
  const restingColumn = (await owner.boundingBox())!
  await expect(owner).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(owner).toHaveCSS('border-width', '0px')
  await captureWindow(app, test.info().outputPath('tool-result-collapsed.png'))
  await expect(card.locator('.tool-heading strong')).toHaveText('读取文本文件')
  await expect(card.locator('.tool-target')).toHaveText('note.txt')
  await expect(card.locator('.tool-status')).toHaveText('成功')
  expect((await owner.boundingBox())!.x).toBeCloseTo(restingColumn.x, 0)
  expect((await owner.boundingBox())!.width).toBeCloseTo(restingColumn.width, 0)
  await expect(owner.getByTestId('execution-step')).toHaveCount(0)
  await expect(owner.getByTestId('tool-call')).toBeVisible()
  await expect(card).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(card).toHaveCSS('border-width', '0px')
  await expect(owner.locator('.tool-disclosure')).not.toHaveAttribute('open', '')
  await expect(owner.locator('.tool-details')).toBeHidden()
  await expect(owner.getByTestId('run-attempt')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('tool-result-owned.png'))
  await owner.locator('.tool-heading').press('Enter')
  await expect(owner.locator('.tool-details')).toBeVisible()
  await expect(owner.locator('.tool-details')).toContainText('TOKEN_E2E_42')
  await owner.getByText('原始记录 · 只读', { exact: true }).click()
  expect(JSON.parse((await owner.locator('.tool-details details pre').textContent())!)).toEqual(state.toolCalls[0])
  await expect(card.getByRole('button', { name: '完整执行记录', exact: true, includeHidden: true })).toHaveCount(0)
  await owner.locator('> .reply-footer').hover()
  await owner.getByRole('button', { name: '消息操作', exact: true }).click()
  await owner.getByRole('button', { name: '生成记录', exact: true }).click()
  const records = page.getByRole('dialog', { name: '生成记录', exact: true })
  await expect(records.getByTestId('run-attempt').locator('> .hint').first()).toContainText('发送 · 成功 · 当前正文来源')
  await expect(records.getByTestId('execution-step')).toHaveCount(1)
  await records.getByRole('button', { name: '关闭生成记录', exact: true }).click()
  await expect(owner.getByTestId('execution-step')).toHaveCount(0)
  await app.close(); await launch(); await openSession(page, '工具验收会话')
  await expect(page.locator(`[data-reply-id="${active.replyId}"]`).getByTestId('tool-call')).toHaveCount(1)
  expect((await load(id)).runSteps).toEqual(state.runSteps)
})

test('助手短文、长文、代码与工具共享稳定阅读列，用户气泡收缩且窄窗口不溢出', async () => {
  const { id } = await setup()
  for (const text of [
    '简短回答。',
    '较长的普通回答限制阅读宽度，另一侧保留留白。'.repeat(12),
    `\`\`\`ts\nconst value = "${'0123456789'.repeat(30)}"\n\`\`\``,
    '| 第一列 | 第二列 | 第三列 | 第四列 | 第五列 | 第六列 | 第七列 |\n| --- | --- | --- | --- | --- | --- | --- |\n| 内容 | 内容 | 内容 | 内容 | 内容 | 内容 | 内容 |',
  ]) await edit(id, { type: 'message.insert', role: 'assistant', text })
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id)
  await expect(page.locator('.from-assistant')).toHaveCount(5)
  const checkWidths = async () => {
    const sizes = await page.locator('.message-list').evaluate((list) => {
      const column = list.querySelector('.message-column')!.getBoundingClientRect()
      return {
        available: column.width,
        left: column.left,
        assistants: [...list.querySelectorAll('.from-assistant')].map((card) => ({ width: card.getBoundingClientRect().width, left: card.getBoundingClientRect().left, background: getComputedStyle(card).backgroundColor, border: getComputedStyle(card).borderWidth })),
        user: list.querySelector('.from-user')!.getBoundingClientRect().width,
        userRight: list.querySelector('.from-user')!.getBoundingClientRect().right,
        right: column.right,
        overflow: list.scrollWidth > list.clientWidth || document.documentElement.scrollWidth > innerWidth,
      }
    })
    for (const card of sizes.assistants) {
      expect(card.width).toBeCloseTo(sizes.available, 0)
      expect(card.left).toBeCloseTo(sizes.left, 0)
      expect(card.background).toBe('rgba(0, 0, 0, 0)')
      expect(card.border).toBe('0px')
    }
    expect(sizes.user).toBeLessThan(sizes.available)
    expect(sizes.userRight).toBeCloseTo(sizes.right, 0)
    expect(sizes.overflow).toBe(false)
  }
  for (const width of [1200, 600]) {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 1000), width)
    await page.setViewportSize({ width, height: 1000 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(width)
    await checkWidths()
    await page.locator('.message-list').evaluate((list) => { list.scrollTop = 0 })
    await captureWindow(app, test.info().outputPath(`message-width-${width}.png`))
  }
  expect(await page.locator('.from-assistant .markdown-body pre').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  expect(await page.locator('.from-assistant .markdown-table').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await finish(id, call.runId)
  await expect(page.getByTestId('execution-message')).toHaveCount(0)
  await checkWidths()
})

test('模型可在多轮工具后无正文收尾，保留全部台词且下次只发送一份', async () => {
  const { id } = await setup()
  responsePlan = ['tool', 'tool', 'tool']
  const lines = ['我来看看。', '找到了。', '']
  let turn = 0
  toolArgs = (name) => {
    toolText = lines[turn++]
    return { ...fileArgs(name), ...(turn === 3 ? { end_turn: true } : {}) }
  }
  const state = await runWithApproval(id, true)
  const run = state.runs[0], reply = state.session!.messages.at(-1)!
  expect(run).toMatchObject({ status: 'succeeded', text: '我来看看。\n\n找到了。', outputMessageId: reply.id })
  expect(run.requests).toHaveLength(3)
  expect(state.toolCalls.map((call) => call.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
  expect(reply.text).toBe(run.text)
  await page.reload(); await openSession(page, '工具验收会话')
  const owner = page.locator(`[data-message-id="${reply.id}"]`)
  await expect(owner.locator('> .message-text')).toHaveText(lines.slice(0, 2))
  await expect(owner.getByTestId('tool-call')).toHaveCount(3)
  const next = await edit(id, { type: 'send', text: '接下来呢？' })
  if (next.kind !== 'run') throw new Error('没有运行')
  const done = await finish(id, next.id)
  const payload = JSON.parse(done.runs[0].requests[0].payloadJson)
  const history = JSON.stringify(payload.messages)
  for (const line of lines.slice(0, 2)) expect(history.split(line)).toHaveLength(2)
  expect(payload.messages.filter((message: { role: string }) => message.role === 'tool')).toHaveLength(3)
})

test('工具先收尾但模型始终未给正文时，保留已执行结果并提示，不自动重跑', async () => {
  const { id } = await setup()
  responsePlan = ['tool', 'answer']; answerText = ''; toolThinking = '正文尚未写出。'
  toolArgs = name => ({ ...fileArgs(name), end_turn: true })
  const done = await runWithApproval(id)
  const run = done.runs[0]
  expect(run).toMatchObject({ status: 'failed', text: '', outputMessageId: null, error: expect.stringContaining('模型未输出正文') })
  expect(run.requests).toHaveLength(2)
  expect(done.session!.messages.map(({ author }) => author)).toEqual(['user'])
  expect(done.toolCalls).toHaveLength(1)
  expect(done.toolCalls[0].status).toBe('succeeded')
  expect(JSON.parse(run.requests[1].payloadJson).messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: done.toolCalls[0].callId }))
  await page.reload(); await openSession(page, '工具验收会话')
  await expect(page.getByTestId('execution-message')).toContainText('有工具已执行，但模型未输出正文。')
})

test('非流式工具结果回填后立即显示等待模型响应，直到完整回复到达', async () => {
  const { id } = await setup('assistant', 'non-streaming')
  responsePlan = ['tool', 'answer']; holdAfterTool = true; toolText = '我先检查。'
  await page.reload(); await openSession(page, '工具验收会话')
  await sendInChat('读取 note.txt')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await expect.poll(() => releaseModelResponse !== undefined).toBe(true)
  const held = await load(id)
  expect(held.active[0]).toMatchObject({ phase: 'waiting', sequence: 2, text: '', thinking: '' })
  expect(held.runSteps).toHaveLength(1)
  expect(held.toolCalls[0].status).toBe('succeeded')
  await expect(page.getByTestId('streaming-message').getByText('等待模型响应', { exact: true })).toBeVisible()
  await expect(page.getByText(answerText, { exact: true })).toHaveCount(0)
  releaseModelResponse?.()
  const finished = await finish(id, call.runId)
  expect(finished.runs[0]).toMatchObject({ status: 'succeeded', text: `${toolText}\n\n${answerText}` })
  expect(finished.runSteps.map((step) => step.sequence)).toEqual([1, 2])
})

test('正文优先单次工具等待续答时直接查看结果，单批工具不套第二层目录', async () => {
  const { id } = await setup('assistant', 'non-streaming')
  await edit(id, { type: 'session.settings', settings: { ...(await load(id)).session!.settings, replyDisplayMode: 'body-first' } })
  responsePlan = ['tool', 'answer', 'tool', 'answer']; holdAfterTool = true
  await page.reload(); await openSession(page, '工具验收会话')
  await sendInChat('读取 note.txt')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'resource' } })
  await expect.poll(() => !!releaseModelResponse).toBe(true)
  const row = page.locator('.message-card.from-assistant').last()
  await row.getByRole('button', { name: /等待模型继续回答/ }).press('Enter')
  const result = row.getByText(/合成工具资料 TOKEN_E2E_42/)
  await expect(result).toBeVisible()
  await expect(row.getByTestId('generation-status')).toHaveCount(1)
  holdAfterTool = false; releaseModelResponse!()
  await expect(row).toHaveAttribute('data-testid', 'chat-message')
  await expect(result).toBeVisible()
  const details = row.getByRole('button', { name: '本轮详情', exact: true })
  const summary = row.getByText('读取文本文件 · note.txt · 成功', { exact: true })
  await expect(summary).toBeVisible()
  await details.press('Space'); await expect(result).toBeHidden(); await expect(summary).toBeHidden()
  await details.press('Enter'); await expect(result).toBeVisible()
  batchSize = 2; await sendInChat('再核对两次')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await details.press('Space')
  await expect(row.getByTestId('tool-call').filter({ visible: true })).toHaveCount(2)
  await expect(row.getByText('读取文本文件 ×2', { exact: true })).toBeVisible()
})

test('同一回复的多轮与批量工具保留时间线，不跨中间说明合并', async () => {
  const { id } = await setup(); responsePlan = ['tool', 'tool', 'answer']; batchSize = 2; toolText = '按步骤读取并核对文件。'
  const state = await runWithApproval(id, true)
  expect(state.runs[0].status).toBe('succeeded'); expect(state.toolCalls.map((call) => call.step)).toEqual([1, 1, 2, 2])
  expect(state.runSteps.map((step) => step.sequence)).toEqual([1, 2, 3]); expect(state.toolGroups).toHaveLength(2)
  await page.reload(); await openSession(page, '工具验收会话')
  const owner = page.locator(`[data-reply-id="${state.runs[0].replyId}"]`)
  const groups = owner.getByTestId('reply-activity')
  await expect(groups.locator('.activity-toggle')).toHaveText(['读取文本文件 ×2', '读取文本文件 ×2'])
  await expect(owner.locator('> .message-text')).toHaveText([toolText, toolText, answerText])
  await expect(owner.getByTestId('tool-batch')).toHaveCount(0)
  await expect(owner.getByTestId('execution-step')).toHaveCount(0)
  await expect(owner.getByTestId('tool-call')).toHaveCount(4)
  await expect(owner.locator('[data-testid="tool-call"]:visible')).toHaveCount(0)
  await expect(groups.locator('.message-text')).toHaveCount(0)
  await groups.nth(0).locator('.activity-toggle').press('Enter')
  await expect(groups.nth(0).locator('[data-testid="tool-call"]:visible')).toHaveCount(2)
  await expect(groups.nth(1).locator('[data-testid="tool-call"]:visible')).toHaveCount(0)
  await groups.nth(0).locator('.activity-toggle').press('Enter')
  await captureWindow(app, test.info().outputPath('activity-multiple-calls.png'))
  await owner.hover(); await owner.getByRole('button', { name: '消息操作', exact: true }).click(); await owner.getByRole('button', { name: '生成记录', exact: true }).click()
  const records = page.getByRole('dialog', { name: '生成记录', exact: true })
  await expect(records.getByTestId('execution-step')).toHaveCount(2)
  for (const step of await records.getByTestId('execution-step').all()) {
    const toggle = step.getByRole('button', { name: /步骤/ }), calls = step.getByTestId('tool-call')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(calls).toHaveCount(2)
    for (const call of await calls.all()) await expect(call).toBeHidden()
    await toggle.press('Enter')
    await expect(step.locator('.step-text')).toHaveText(toolText)
    for (const call of await calls.all()) await expect(call).toBeVisible()
    await toggle.press('Enter')
    await expect(step.locator('.step-text')).toBeHidden()
    for (const call of await calls.all()) await expect(call).toBeHidden()
  }
  await captureWindow(app, test.info().outputPath('execution-steps-collapsed.png'))
  await records.getByRole('button', { name: '关闭生成记录', exact: true }).click()
  await expect(owner.getByTestId('execution-step')).toHaveCount(0)
  await expect(groups).toHaveCount(2)
  await expect(page.getByTestId('chat-message').first().getByTestId('tool-call')).toHaveCount(0)
})

test('工具区间合成一项，展开严格保留交错调用的时间顺序', async () => {
  const { id } = await setup()
  toolNames = ['list_directory', 'list_directory', 'read_file', 'list_directory', 'read_file', 'search_files', 'list_directory', 'read_file']
  batchSize = toolNames.length
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('交替列出目录、读取与搜索资料')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id)
  for (const label of ['列出目录', '读取文本文件', '搜索目录内文本']) {
    const pending = page.getByTestId('tool-call').filter({ has: page.getByRole('button', { name: '允许这次调用', exact: true }) })
    await expect(pending.locator('.tool-heading strong')).toHaveText(label)
    await pending.getByRole('button', { name: /^本会话允许(列出此目录|读取此文件|在此路径下搜索任意文本)$/u }).click()
  }
  const state = await finish(id, call.runId)
  expect(state.runs[0].status).toBe('succeeded')
  expect(state.toolCalls.map((call) => call.name)).toEqual(toolNames)
  const activity = page.getByTestId('reply-activity')
  await expect(activity.getByTestId('tool-batch')).toHaveCount(0)
  await expect(activity.locator('.activity-toggle')).toHaveText('列出目录 ×4 · 读取文本文件 ×3 · 搜索目录内文本 ×1')
  await expect(activity.locator('[data-testid="tool-call"]:visible')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('mixed-call-summary.png'))
  await activity.locator('.activity-toggle').press('Enter')
  await expect(activity.locator('[data-testid="tool-call"]:visible')).toHaveCount(8)
  expect(await activity.getByTestId('tool-call').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-call-id')))).toEqual(state.toolCalls.map((call) => call.callId))
  await expect(activity.locator('.tool-heading strong')).toHaveText(['列出目录', '列出目录', '读取文本文件', '列出目录', '读取文本文件', '搜索目录内文本', '列出目录', '读取文本文件'])
  await captureWindow(app, test.info().outputPath('mixed-calls-original-order.png'))
  await activity.locator('.activity-toggle').press('Enter')
  await page.reload(); await openSession(page, '工具验收会话')
  await activity.locator('.activity-toggle').press('Enter')
  expect(await activity.getByTestId('tool-call').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-call-id')))).toEqual(state.toolCalls.map((call) => call.callId))
})

test('188 次文件调用收拢成一个计数项，展开保留原始调用顺序', async () => {
  const { id } = await setup()
  toolNames = [...Array<string>(44).fill('list_directory'), ...Array<string>(111).fill('read_file'), ...Array<string>(33).fill('search_files')]
  batchSize = toolNames.length
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('列目录、读取并搜索资料')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id)
  for (const label of ['列出目录', '读取文本文件', '搜索目录内文本']) {
    const pending = page.getByTestId('tool-call').filter({ has: page.getByRole('button', { name: '允许这次调用', exact: true }) })
    await expect(pending.locator('.tool-heading strong')).toHaveText(label)
    await pending.getByRole('button', { name: /^本会话允许(列出此目录|读取此文件|在此路径下搜索任意文本)$/u }).click()
  }
  const state = await finish(id, call.runId)
  expect(state.runs[0].status).toBe('succeeded')
  expect(state.toolCalls).toHaveLength(188)
  expect(state.toolCalls.every((call) => call.status === 'succeeded')).toBe(true)
  const activity = page.getByTestId('reply-activity')
  await expect(activity).toHaveAttribute('data-expanded', 'false')
  await expect(activity.getByTestId('tool-batch')).toHaveCount(0)
  await expect(activity.locator('.activity-toggle')).toHaveText('列出目录 ×44 · 读取文本文件 ×111 · 搜索目录内文本 ×33')
  await expect(activity.locator('[data-testid="tool-call"]:visible')).toHaveCount(0)
  expect((await activity.boundingBox())!.height).toBeLessThan(220)
  await captureWindow(app, test.info().outputPath('188-calls-three-types.png'))
  const toggle = activity.locator('.activity-toggle')
  await toggle.press('Enter')
  await expect(activity.locator('[data-testid="tool-call"]:visible')).toHaveCount(188)
  expect(await activity.getByTestId('tool-call').evaluateAll((elements) => elements.map((element) => element.getAttribute('data-call-id')))).toEqual(state.toolCalls.map((call) => call.callId))
  await toggle.press('Enter')
  await expect(activity.locator('[data-testid="tool-call"]:visible')).toHaveCount(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 820))
  await page.setViewportSize({ width: 480, height: 820 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('188-calls-three-types-narrow.png'))
})

test('切换回复版本同步对应工具记录，不重放工具或改写历史开关', async () => {
  const { id } = await setup(); answerText = '第一版回答 TOKEN_E2E_42'
  const initial = await runWithApproval(id, true), message = initial.session!.messages.at(-1)!
  const firstRun = initial.runs[0].id
  await page.reload(); await openSession(page, '工具验收会话')
  responsePlan = ['tool', 'answer']; toolNames = ['list_directory', 'read_file']; batchSize = 2; answerText = '第二版回答 TOKEN_E2E_42'
  const owner = page.locator(`[data-message-id="${message.id}"]`)
  await owner.getByRole('button', { name: '重新生成', exact: true }).press('Enter')
  const pending = await waiting(id)
  const approve = owner.getByRole('button', { name: '允许这次调用', exact: true })
  await expect(approve).toBeVisible()
  await expect(owner.getByText(message.text, { exact: true })).toHaveCount(0)
  await expect(owner.locator(`[data-testid="tool-call"][data-run-id="${firstRun}"]`)).toHaveCount(0)
  await approve.click()
  const completed = await finish(id, pending.runId)
  await expect(owner.getByTestId('reply-versions')).toHaveText('2 / 2')
  await expect(owner.locator('> .markdown-body')).toHaveText(answerText)
  await expect(owner.getByTestId('tool-call')).toHaveCount(2)
  await expect(owner.getByText('列出目录 ×1 · 读取文本文件 ×1', { exact: true })).toBeVisible()
  const column = (await owner.boundingBox())!, pager = (await owner.getByTestId('reply-versions').boundingBox())!
  await owner.getByText('列出目录 ×1 · 读取文本文件 ×1', { exact: true }).click()
  await owner.locator('.tool-heading').first().press('Enter')
  expect((await owner.boundingBox())!.width).toBeCloseTo(column.width, 0)
  expect((await owner.getByTestId('reply-versions').boundingBox())!.x).toBeCloseTo(pager.x, 0)
  await owner.getByRole('button', { name: '上一个回复版本', exact: true }).click()
  await expect(owner.locator('> .markdown-body')).toHaveText('第一版回答 TOKEN_E2E_42')
  await expect(owner.getByTestId('tool-call')).toHaveCount(1)
  await expect(owner.getByTestId('tool-call')).toHaveAttribute('data-run-id', firstRun)
  await expect(owner.locator('.tool-heading').getByText('读取文本文件', { exact: true })).toBeVisible()
  const selected = await load(id)
  expect(selected.toolCalls).toEqual(completed.toolCalls)
  expect(completed.toolGroups[0]).toEqual({ ...initial.toolGroups[0], otherVersion: true })
  expect(completed.toolGroups[1].otherVersion).toBeUndefined()
  expect(selected.toolGroups).toEqual([initial.toolGroups[0], { ...completed.toolGroups[1], otherVersion: true }])
  expect(requests).toHaveLength(4)
  expect(selected.preview?.ok && selected.preview.value.messages.some((message) => message.role === 'assistant' && message.content === '第一版回答 TOKEN_E2E_42')).toBe(true)
  expect(selected.preview?.ok && selected.preview.value.messages.some((message) => message.role === 'assistant' && message.content === '第二版回答 TOKEN_E2E_42')).toBe(false)
  await owner.hover(); await owner.getByRole('button', { name: '消息操作', exact: true }).click(); await owner.getByRole('button', { name: '生成记录', exact: true }).click()
  const records = page.getByRole('dialog', { name: '生成记录', exact: true })
  await expect(records.getByTestId('run-attempt')).toHaveCount(2)
  const previous = records.locator(`[data-testid="run-attempt"][data-run-id="${pending.runId}"]`)
  await previous.getByRole('button', { name: /步骤 1/ }).click()
  await expect(previous.locator('.tool-heading strong')).toHaveText(['列出目录', '读取文本文件'])
})

test('重新生成和它的重试排除目标回复各次尝试，保留更早的对话和工具结果', async () => {
  const { id } = await setup()
  answerText = '保留的更早回复'; toolText = '保留的更早工具说明'
  const earlier = await runWithApproval(id, true)
  answerText = '目标旧正文'; toolText = '目标旧工具说明'; toolThinking = '目标旧工具思考'
  responsePlan = ['tool', 'answer']
  const original = await edit(id, { type: 'send', text: '本轮原问题' })
  if (original.kind !== 'run') throw new Error('没有运行')
  const before = await finish(id, original.id)
  const reply = before.session!.messages.at(-1)!
  const obsolete = before.toolGroups.find((group) => group.runId === original.id)!
  expect(JSON.stringify(obsolete.messages)).toContain('目标旧工具思考')
  // 调整的是注入位置，不是归属。更早的工具组即使锚定在替换目标之前也应保留。
  await edit(id, { type: 'tool.group', groupId: earlier.toolGroups[0].id, enabled: true, beforeMessageId: reply.id })
  await edit(id, { type: 'tool.group', groupId: obsolete.id, enabled: true, beforeMessageId: null })

  const expectCleanInput = (input: unknown) => {
    const json = JSON.stringify(input)
    expect(json).toContain('本轮原问题')
    expect(json).toContain('保留的更早回复')
    expect(json).toContain(earlier.toolCalls[0].callId)
    expect(json).not.toMatch(/目标旧正文|目标旧工具说明|目标旧工具思考/)
    expect(json).not.toContain(before.toolCalls.find((call) => call.runId === original.id)!.callId)
  }
  const preview = async (intent: { type: 'regenerate'; messageId: string } | { type: 'retry'; runId: string }) => {
    const session = (await load(id)).session!
    return page.evaluate((query) => window.chatsupiChat.previewInput(query), { ...intent, sessionId: id, version: session.version })
  }
  const regenerate = { type: 'regenerate', messageId: reply.id } as const
  const predicted = await preview(regenerate)
  expect(predicted.ok).toBe(true)
  if (!predicted.ok) throw new Error(predicted.error)
  expectCleanInput(predicted.messages)
  expect(predicted.excluded).toContainEqual(expect.objectContaining({ id: obsolete.id, reason: '将替换此回复，旧工具调用及结果不参与' }))

  toolText = '失败尝试的工具说明'; toolThinking = '失败尝试的工具思考'
  responsePlan = ['tool', 'failure']
  const start = requests.length
  const replacement = await edit(id, regenerate)
  if (replacement.kind !== 'run') throw new Error('没有运行')
  const failed = await finish(id, replacement.id)
  expectCleanInput(requests[start].messages)
  expect(failed.session!.messages.at(-1)).toEqual(reply)
  const failedGroup = failed.toolGroups.find((group) => group.runId === replacement.id)!
  expect(failedGroup).toMatchObject({ enabled: true, beforeMessageId: null })
  expect(failed.toolCalls.find((call) => call.runId === replacement.id)?.status).toBe('succeeded')

  const retry = { type: 'retry', runId: replacement.id } as const
  const retryPreview = await preview(retry)
  expect(retryPreview.ok).toBe(true)
  if (!retryPreview.ok) throw new Error(retryPreview.error)
  expectCleanInput(retryPreview.messages)
  expect(retryPreview.excluded).toContainEqual(expect.objectContaining({ id: failedGroup.id }))
  expect(JSON.stringify(retryPreview.messages)).not.toMatch(/失败尝试的工具说明|失败尝试的工具思考/)
  responsePlan = ['answer']; answerText = '新版本直接回答'
  const retryStart = requests.length
  const retried = await edit(id, retry)
  if (retried.kind !== 'run') throw new Error('没有运行')
  const final = await finish(id, retried.id)
  expectCleanInput(requests[retryStart].messages)
  expect(JSON.stringify(requests[retryStart].messages)).not.toMatch(/失败尝试的工具说明|失败尝试的工具思考/)
  expect(final.session!.messages.at(-1)).toMatchObject({ id: reply.id, text: answerText })
  expect(final.toolGrants).toEqual(before.toolGrants)
  expect(final.toolGroups).toEqual(failed.toolGroups.map(group => group.id === obsolete.id ? { ...group, otherVersion: true } : group))
  expect(final.preview?.ok && final.preview.value.messages.filter(m => m.role === 'toolResult').map(m => m.toolGroupId)).toEqual([earlier.toolGroups[0].id])
  expect(final.toolCalls).toEqual(failed.toolCalls)
  expect(final.runs.find((run) => run.id === original.id)?.requests).toEqual(before.runs[0].requests)
  await page.reload(); await openSession(page, '工具验收会话')
  const owner = page.locator(`[data-message-id="${reply.id}"]`)
  await expect(owner).toContainText(answerText)
  await expect(owner.getByTestId('tool-call')).toHaveCount(0)
})

test('重新生成失败和重试保留同一回复身份，旧调用按历史尝试展示', async () => {
  const { id } = await setup(), initial = await runWithApproval(id), message = initial.session!.messages.at(-1)!
  responsePlan = ['tool', 'failure']
  const result = await edit(id, { type: 'regenerate', messageId: message.id }); if (result.kind !== 'run') throw new Error('没有运行')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: result.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  const failed = await finish(id, result.id)
  expect(failed.session!.messages.at(-1)).toEqual(message)
  expect(failed.executions.every((run) => run.replyId === message.id)).toBe(true)
  await page.reload(); await openSession(page, '工具验收会话')
  const owner = page.locator(`[data-reply-id="${message.id}"]`)
  await expect(page.getByTestId('chat-message')).toHaveCount(2)
  await expect(owner).toContainText('本次尝试：失败')
  await expect(owner.getByTestId('reply-versions')).toHaveCount(0)
  await expect(owner.locator('.tool-heading').getByText('读取文本文件', { exact: true })).toBeVisible()
  await expect(owner.getByTestId('tool-call')).toHaveCount(1)
  await owner.hover(); await owner.getByRole('button', { name: '消息操作', exact: true }).click(); await owner.getByRole('button', { name: '生成记录', exact: true }).click()
  const records = page.getByRole('dialog', { name: '生成记录', exact: true })
  await expect(records.getByTestId('run-attempt')).toHaveCount(2)
  await expect(records.getByTestId('tool-call')).toHaveCount(2)
  await records.locator(`[data-testid="run-attempt"][data-run-id="${initial.runs[0].id}"]`).getByRole('button', { name: /步骤 1/ }).click()
  await expect(records.locator(`[data-testid="tool-call"][data-run-id="${initial.runs[0].id}"]`)).toBeVisible()
  await records.getByRole('button', { name: '关闭生成记录', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: /下次重试或重新生成/ })).toHaveCount(0)
  responsePlan = ['tool', 'answer']
  await page.getByRole('button', { name: '重试', exact: true }).click()
  const retryCall = await waiting(id)
  await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
  const final = await finish(id, retryCall.runId)
  expect(final.session!.messages.at(-1)!.id).toBe(message.id)
  expect(final.executions.every((run) => run.replyId === message.id)).toBe(true)
  expect(final.toolCalls.slice(0, 2)).toEqual(failed.toolCalls)
  expect(final.toolCalls.at(-1)).toMatchObject({ runId: retryCall.runId, status: 'succeeded' })
  await expect(owner.locator('.tool-heading').getByText('读取文本文件', { exact: true })).toBeVisible()
  await expect(owner.getByTestId('reply-versions')).toHaveText('2 / 2')
  await captureWindow(app, test.info().outputPath('retry-tools-no-toggle.png'))
})

test('无正文的直接生成取消保留执行卡片，重试复用身份且不插入虚构上下文', async () => {
  const { id } = await setup()
  await page.reload(); await openSession(page, '工具验收会话')
  const started = await edit(id, { type: 'generate' }); if (started.kind !== 'run') throw new Error('没有运行')
  const call = await waiting(id), replyId = (await load(id)).active[0].replyId
  await command({ type: 'stop', sessionId: id, runId: call.runId })
  const cancelled = await finish(id, call.runId)
  expect(cancelled.session!.messages).toHaveLength(0)
  const owner = page.locator(`[data-reply-id="${replyId}"]`)
  await expect(owner.getByRole('heading', { name: '生成已取消' })).toBeVisible()
  await expect(owner.getByTestId('tool-call')).toHaveCount(1)
  expect(cancelled.preview?.ok && cancelled.preview.value.messages.some((message) => message.role === 'assistant')).toBe(false)
  responsePlan = ['answer']
  const retry = await edit(id, { type: 'retry', runId: call.runId }); if (retry.kind !== 'run') throw new Error('没有运行')
  const final = await finish(id, retry.id)
  expect(final.session!.messages).toHaveLength(1); expect(final.session!.messages[0].id).toBe(replyId)
  await expect(owner).toHaveAttribute('data-testid', 'chat-message')
  await expect(page.getByTestId('execution-message')).toHaveCount(0)
  await expect(owner.getByTestId('reply-activity')).toHaveCount(0)
  await owner.hover(); await owner.getByRole('button', { name: '消息操作', exact: true }).click(); await owner.getByRole('button', { name: '生成记录', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '生成记录', exact: true }).getByTestId('tool-call')).toHaveCount(1)
})

test('上下文位置与消息调序不改变工具归属，删除回复仅在记录页保留执行', async () => {
  const { id } = await setup(), state = await runWithApproval(id), reply = state.session!.messages.at(-1)!
  await edit(id, { type: 'message.insert', role: 'user', text: '新位置消息' })
  const anchor = (await load(id)).session!.messages.at(-1)!
  await edit(id, { type: 'tool.group', groupId: state.toolGroups[0].id, enabled: true, beforeMessageId: anchor.id })
  await edit(id, { type: 'message.move', messageId: reply.id, direction: 'up' })
  await page.reload(); await openSession(page, '工具验收会话')
  await expect(page.getByTestId('chat-message').first()).toHaveAttribute('data-reply-id', reply.id)
  await expect(page.getByTestId('chat-message').first().getByTestId('tool-call')).toHaveCount(1)
  await expect(page.locator(`[data-message-id="${anchor.id}"]`).getByTestId('tool-call')).toHaveCount(0)
  await edit(id, { type: 'message.delete', messageId: reply.id }); await page.reload(); await openSession(page, '工具验收会话')
  await expect(page.getByTestId('tool-call')).toHaveCount(0); await expect(page.getByTestId('execution-message')).toHaveCount(0)
  expect((await load(id)).toolGroups[0]).toEqual({ ...state.toolGroups[0], beforeMessageId: anchor.id, enabled: false })
  expect((await load(id)).preview?.ok).toBe(true)
  await openContextTools()
  await page.getByText('全部执行记录 · 1 次调用', { exact: true }).click()
  await expect(page.getByRole('dialog').locator('strong').filter({ hasText: '所属助手回复已删除 · 记录保留' })).toBeVisible()
  await expect(page.getByRole('dialog').getByTestId('tool-call')).toHaveCount(1)
})

test('删除工具历史定位的消息后自动排除历史，保留执行记录并能继续发送', async () => {
  const { id } = await setup(), before = await runWithApproval(id), reply = before.session!.messages.at(-1)!
  await page.reload(); await openSession(page, '工具验收会话')
  await page.locator(`[data-message-id="${reply.id}"]`).hover()
  await page.locator(`[data-message-id="${reply.id}"]`).getByRole('button', { name: '消息操作', exact: true }).click()
  await page.locator(`[data-message-id="${reply.id}"]`).getByRole('button', { name: '删除消息', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除消息？', exact: true }).getByRole('button', { name: '删除消息', exact: true }).click()
  await expect.poll(async () => (await load(id)).toolGroups[0].enabled).toBe(false)
  const deleted = await load(id)
  expect(deleted.toolCalls).toEqual(before.toolCalls); expect(deleted.runSteps).toEqual(before.runSteps)
  expect(deleted.toolGroups[0]).toEqual({ ...before.toolGroups[0], enabled: false })
  expect(deleted.runs).toEqual(before.runs); expect(deleted.preview?.ok).toBe(true)
  responsePlan = ['answer']
  const sent = await edit(id, { type: 'send', text: '继续聊天' }); if (sent.kind !== 'run') throw new Error('没有运行')
  expect((await finish(id, sent.id)).runs[0].status).toBe('succeeded')
  expect(requests.at(-1)?.messages.some((message) => message.role === 'tool')).toBe(false)
  await app.close(); await launch()
  expect((await load(id)).toolGroups[0].enabled).toBe(false)
})

test('移除无正文卡片同时排除多次尝试的工具历史，直接生成不再带回结果', async () => {
  const { id } = await setup()
  const kept = await runWithApproval(id, true)
  responsePlan = ['tool', 'tool', 'failure']
  const first = await edit(id, { type: 'generate' })
  if (first.kind !== 'run') throw new Error('未开始生成')
  const failed = await finish(id, first.id)
  expect(failed.generation.resume).toMatchObject({ runId: first.id, issue: null })
  responsePlan = ['tool', 'failure']
  const resumed = await edit(id, { type: 'resume', runId: first.id })
  if (resumed.kind !== 'run') throw new Error('未从断点继续')
  await finish(id, resumed.id)
  await edit(id, { type: 'tool.group', groupId: failed.toolGroups[1].id, enabled: true, beforeMessageId: kept.session!.messages.at(-1)!.id })
  const before = await load(id)
  expect(before.toolGroups.map(g => g.enabled)).toEqual([true, true, true, true])
  await page.reload(); await openSession(page, '工具验收会话')
  const card = page.getByTestId('execution-message')
  await card.getByRole('button', { name: '从聊天中移除', exact: true }).click()
  await expect(card).toHaveCount(0)
  const after = await load(id)
  expect(after.toolGroups).toEqual([...kept.toolGroups, ...before.toolGroups.slice(1).map(group => ({ ...group, enabled: false }))])
  expect(after.session!.version).toBe(before.session!.version + 1)
  expect(after.session!.messages).toEqual(before.session!.messages)
  expect(after.runs).toEqual(before.runs); expect(after.toolCalls).toEqual(before.toolCalls); expect(after.runSteps).toEqual(before.runSteps)
  expect(after.preview?.ok && after.preview.value.messages.filter(m => m.role === 'toolResult').map(m => m.toolGroupId)).toEqual([kept.toolGroups[0].id])
  expect(after.generation.retry?.runId).toBe(resumed.id)
  expect(after.generation.resume).toBeNull()
  await expect(edit(id, { type: 'resume', runId: resumed.id })).rejects.toThrow('请使用重试')
  responsePlan = ['answer']
  const next = await edit(id, { type: 'generate' })
  if (next.kind !== 'run') throw new Error('没有运行')
  const done = await finish(id, next.id)
  const payload = done.runs[0].requests[0].payloadJson
  expect(payload).toContain(kept.toolCalls[0].callId)
  for (const call of before.toolCalls.slice(1)) expect(payload).not.toContain(call.callId)
})

test('删除原提问时只排除随卡片消失的工具历史，不影响已有正文的回复', async () => {
  const { id } = await setup()
  const kept = await runWithApproval(id, true)
  await edit(id, { type: 'message.delete', messageId: kept.session!.messages[0].id })
  responsePlan = ['tool', 'failure']
  const started = await edit(id, { type: 'send', text: '检查另一个问题' })
  if (started.kind !== 'run') throw new Error('未开始生成')
  const before = await finish(id, started.id), last = before.toolGroups.at(-1)!
  expect(last).toMatchObject({ runId: started.id, enabled: true, beforeMessageId: null })
  await edit(id, { type: 'message.delete', messageId: before.session!.messages.at(-1)!.id })
  const after = await load(id)
  expect(after.toolGroups).toEqual([...kept.toolGroups, { ...last, enabled: false }])
  expect(after.generation.resume).toBeNull()
  expect(after.runs).toEqual(before.runs)
})

test('直接生成期间删除定位消息，停止后无正文卡片的工具结果不参与后续请求', async () => {
  const { id } = await setup()
  await edit(id, { type: 'message.insert', role: 'user', text: '待删除的问题' })
  const anchor = (await load(id)).session!.messages[0]
  holdAfterTool = '尚未完成的思考'
  const started = await edit(id, { type: 'generate' })
  if (started.kind !== 'run') throw new Error('未开始生成')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: started.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await expect.poll(async () => (await load(id)).active[0]?.phase).toBe('thinking')
  await edit(id, { type: 'message.delete', messageId: anchor.id })
  await command({ type: 'stop', sessionId: id, runId: started.id })
  const stopped = await finish(id, started.id)
  expect(stopped.toolGroups[0]).toMatchObject({ runId: started.id, enabled: false })
  expect(stopped.generation.resume).toBeNull()
  expect(stopped.preview?.ok && stopped.preview.value.messages.some(message => message.role === 'toolResult')).toBe(false)
})

test('v29 已移除卡片遗留的工具历史只排除一次，不覆盖升级后的手动恢复', async () => {
  const { id } = await setup()
  const kept = await runWithApproval(id, true)
  responsePlan = ['tool', 'failure']
  const started = await edit(id, { type: 'generate' })
  if (started.kind !== 'run') throw new Error('未开始生成')
  const before = await finish(id, started.id), last = before.toolGroups.at(-1)!
  expect(last).toMatchObject({ runId: started.id, enabled: true, beforeMessageId: null })
  await app.close()
  const db = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    db.prepare('INSERT INTO dismissed_execution_cards (run_id) VALUES (?)').run(started.id)
    db.exec(`ALTER TABLE chat_runs ADD COLUMN input_json TEXT NOT NULL DEFAULT '{}';
      UPDATE chat_runs SET input_json = (SELECT input_json FROM run_inputs WHERE run_id=chat_runs.id);
      DROP TABLE run_inputs; DROP TABLE request_images; ALTER TABLE request_snapshots DROP COLUMN image_refs_json;
      DROP TABLE entity_library; DROP TABLE scene_status; ALTER TABLE scenes DROP COLUMN options_json;
      DROP TABLE memory_entries; DROP TABLE memory_books;
      CREATE TABLE memory_books (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, entity_id TEXT NOT NULL REFERENCES entity_refs(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE memory_entries (book_id TEXT NOT NULL REFERENCES memory_books(id) ON DELETE CASCADE, key TEXT NOT NULL, entry_json TEXT NOT NULL, PRIMARY KEY(book_id,key));
      DROP TABLE drawing_jobs; ALTER TABLE scenes DROP COLUMN pinned_at;
      DROP TRIGGER remove_initial_source; DROP TRIGGER detach_initial; DROP TABLE initial_sessions;
      DROP TABLE data_changes; DROP TABLE data_rows; DROP TABLE data_tables;
      DROP TABLE session_visits; PRAGMA user_version = 29`)
  } finally { db.close() }
  await launch()
  const migrated = await load(id)
  expect(migrated.toolGroups).toEqual([...kept.toolGroups, { ...last, enabled: false }])
  expect(migrated.toolCalls).toEqual(before.toolCalls); expect(migrated.runs).toEqual(before.runs)
  expect(migrated.generation.resume).toBeNull()
  await edit(id, { type: 'tool.group', groupId: last.id, enabled: true, beforeMessageId: null })
  await app.close(); await launch()
  expect((await load(id)).toolGroups).toEqual(before.toolGroups)
})

test('自动接话等待工具批准，成员拿到结果并回复后才轮到下一位', async () => {
  const { id, entity } = await setup(null)
  const guest = await command({ type: 'entity.create', name: '访客', presetId: null })
  if (guest.kind !== 'entity') throw new Error('未创建第二位成员')
  await edit(id, { type: 'session.members', memberIds: [entity.id, guest.id] })
  await edit(id, { type: 'session.speaker', speakerId: entity.id })
  const { settings } = (await load(id)).session!
  await edit(id, { type: 'session.settings', settings: { ...settings, autoReplyLimit: 2 } })
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByRole('button', { name: '自动接话', exact: true }).click()
  const allow = page.getByRole('button', { name: '允许这次调用', exact: true })
  await expect(allow).toBeVisible()
  expect(requests).toHaveLength(1)
  expect((await load(id)).session!.messages).toHaveLength(0)
  await allow.click()
  await expect(page.getByText('自动接话已完成 2 条回复。', { exact: true })).toBeVisible()
  expect(requests[1].messages.find(message => message.role === 'tool')?.content).toContain('TOKEN_E2E_42')
  expect((await load(id)).session!.messages.map(message => message.speaker?.id)).toEqual([entity.id, guest.id])
})

test('多人会话从此条后删除会排除其他成员被删回复的工具历史', async () => {
  const { id, entity } = await setup()
  const before = await runWithApproval(id)
  const guest = await command({ type: 'entity.create', name: '访客', presetId: null })
  if (guest.kind !== 'entity') throw new Error('未创建第二位成员')
  await edit(id, { type: 'session.members', memberIds: [entity.id, guest.id] })
  const invited = await load(id)
  expect(invited.session!.entityId).toBe(guest.id)
  expect(invited.toolGroups).toHaveLength(0)
  await edit(id, { type: 'message.deleteAfter', messageId: before.session!.messages[0].id })
  await edit(id, { type: 'session.speaker', speakerId: entity.id })
  const after = await load(id)
  expect(after.session!.messages).toEqual(invited.session!.messages.slice(0, 1))
  expect(after.preview?.ok).toBe(true)
  expect(after.toolGroups).toEqual(before.toolGroups.map(group => ({ ...group, enabled: false })))
  expect(after.toolCalls).toEqual(before.toolCalls)
})

test('上下文压缩独立清理工具记录，色带、剩余用量和撤销与实际输入一致', async () => {
  const { id } = await setup()
  await edit(id, { type: 'message.insert', role: 'user', text: '稍后核对文件。'.repeat(20) })
  responsePlan = ['tool', 'tool', 'answer']; batchSize = 2
  const run = await runWithApproval(id, true)
  const config = run.global
  config.models.find(m => m.id === run.session!.settings.modelProfileId)!.capabilities = { contextWindow: 4096 }
  await command({ type: 'global.save', config: { ...config, appearance: { theme: 'dark', background: await darkBackground() } } })
  const original = (await load(id)).contextUsage!
  const estimated = original.toolGroupIds.reduce((n, group) => n + original.tokensBySource[group], 0)
  expect(estimated).toBeGreaterThan(0)
  await page.reload(); await openSession(page, '工具验收会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await page.locator('.context-usage-trigger').click()
  await page.getByRole('button', { name: '上下文压缩', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog', { name: '上下文压缩' })
  await expect(dialog).toHaveAttribute('data-theme', 'dark')
  const clean = dialog.getByRole('button', { name: '清理', exact: true })
  const bar = dialog.locator('.input-preview-rail [data-source="tools"]')
  await expect(dialog.getByRole('button', { name: '压缩', exact: true })).toBeDisabled()
  await expect(dialog.getByText(`预计释放 ${estimated.toLocaleString('zh-CN')} Token`, { exact: false })).toBeVisible()
  await expect(bar).toBeVisible()
  const count = requests.length
  await captureWindow(app, test.info().outputPath('tools-before.png'))
  await clean.press('Enter')
  await expect(dialog.getByRole('status')).toContainText('已清理 2 组工具记录')
  await expect(dialog.getByRole('status')).toContainText(`节省约 ${estimated.toLocaleString('zh-CN')} Token`)
  await expect(bar).toBeHidden()
  await expect(clean).toBeDisabled()
  const after = await load(id)
  expect(after.contextUsage!.estimatedInputTokens).toBe(original.estimatedInputTokens! - estimated)
  expect(after.toolGroups).toEqual(run.toolGroups)
  expect(after.toolCalls).toEqual(run.toolCalls)
  expect(after.session!.messages).toEqual(run.session!.messages)
  await captureWindow(app, test.info().outputPath('tools-after.png'))
  await dialog.getByRole('button', { name: '撤销' }).press('Enter')
  await expect(bar).toBeVisible()
  expect((await load(id)).contextUsage).toEqual(original)
  expect(requests).toHaveLength(count)
  await dialog.getByText('高级设置', { exact: true }).press('Enter')
  await dialog.getByLabel('最近保留原文（条）').fill('1')
  await dialog.getByLabel('摘要指令').focus()
  await expect(dialog.getByLabel('摘要指令')).toBeInViewport()
  await page.keyboard.press('ControlOrMeta+s')
  await expect(dialog.getByText('已保存当前成员的压缩设置。')).toBeVisible()
  responsePlan = ['answer']; answerText = '核对文件'
  await dialog.getByRole('button', { name: '压缩', exact: true }).press('Enter')
  await expect(dialog.getByText('已压缩 1 条消息')).toBeVisible()
  await expect(bar).toBeVisible()
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '查看摘要' }).scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('summary-divider.png'))
})

test('批量整理按完整工具批次排除、恢复，保留聊天消息、历史位置和运行记录', async () => {
  const { id } = await setup()
  responsePlan = ['tool', 'tool', 'answer']; batchSize = 2
  const before = await runWithApproval(id, true)
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByRole('button', { name: /^上下文预览/ }).click()
  await page.getByRole('button', { name: '批量整理' }).click()
  const batch = page.getByRole('dialog', { name: '批量整理', exact: true })
  await batch.getByLabel('筛选来源').selectOption({ label: '工具历史' })
  await expect(batch.getByRole('checkbox')).toHaveCount(2)
  await batch.getByRole('button', { name: '全选当前结果' }).click()
  await batch.getByRole('button', { name: '排除上下文' }).click()
  await expect(batch.getByText('已排除', { exact: true })).toHaveCount(2)
  const excluded = await load(id)
  expect(excluded.session!.messages).toEqual(before.session!.messages)
  expect(excluded.toolGroups).toEqual(before.toolGroups.map(group => ({ ...group, enabled: false })))
  expect(excluded.preview?.ok && excluded.preview.value.messages.some(message => message.toolGroupId)).toBe(false)
  await batch.getByRole('button', { name: '撤销上次排除（2 项）' }).click()
  await expect(batch.getByText('已排除', { exact: true })).toHaveCount(0)
  const restored = await load(id)
  expect(restored.toolGroups).toEqual(before.toolGroups)
  expect(restored.runs).toEqual(before.runs)
  expect(restored.toolCalls).toEqual(before.toolCalls)
})

test('可单独删除完整工具历史，其他组和执行记录保留，取消删除不改动数据', async () => {
  const { id } = await setup(); responsePlan = ['tool', 'tool', 'answer']; batchSize = 2
  const before = await runWithApproval(id, true), [first, second] = before.toolGroups
  expect(before.toolCalls).toHaveLength(4)
  await page.reload(); await openSession(page, '工具验收会话')
  await openContextTools()
  await page.getByText('工具历史的上下文参与与位置', { exact: true }).click()
  const history = page.locator(`[data-group-id="${first.id}"]`)
  await history.getByRole('button', { name: '删除这条工具历史', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除工具历史？', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
  expect((await load(id)).toolGroups).toEqual(before.toolGroups)
  await history.getByRole('button', { name: '删除这条工具历史', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除工具历史？', exact: true }).getByRole('button', { name: '删除工具历史', exact: true }).click()
  await expect(history).toHaveCount(0)
  const after = await load(id)
  expect(after.toolGroups).toEqual([second]); expect(after.toolCalls).toEqual(before.toolCalls)
  expect(after.runSteps).toEqual(before.runSteps); expect(after.runs).toEqual(before.runs)
  expect(after.session!.version).toBe(before.session!.version + 1)
  expect(after.preview?.ok && after.preview.value.messages.filter((message) => message.role === 'toolResult')).toHaveLength(2)
  await captureWindow(app, test.info().outputPath('tool-history-delete.png'))
  await app.close(); await launch()
  expect((await load(id)).toolGroups).toEqual([second])
  const generated = await edit(id, { type: 'generate' }); if (generated.kind !== 'run') throw new Error('没有运行')
  expect((await finish(id, generated.id)).runs[0].status).toBe('succeeded')
  expect(requests.at(-1)?.tools).toHaveLength(3)
  expect(requests.at(-1)?.messages.filter((message) => message.role === 'tool')).toHaveLength(2)
  const firstCall = first.messages.find((message) => message.role === 'toolResult')!
  if (firstCall.role !== 'toolResult') throw new Error('缺少工具结果')
  expect(JSON.stringify(requests.at(-1))).not.toContain(firstCall.toolCallId)
})

test('会话可暂时关闭跨轮工具历史，保留逐组选择和本轮工具反馈', async () => {
  const { id } = await setup()
  toolThinking = '上轮工具的公开思考。'
  const before = await runWithApproval(id, true)
  const oldCall = before.toolCalls[0]
  expect(before.toolGroups[0].enabled).toBe(true)
  await page.reload(); await openSession(page, '工具验收会话')
  const settings = page.getByRole('dialog', { name: '会话设置', exact: true })
  const changeHistory = async (value: string) => {
    await page.getByRole('button', { name: '会话设置', exact: true }).click()
    await settings.getByRole('tab', { name: '上下文与工具' }).click()
    await settings.getByLabel('跨轮工具历史').selectOption(value)
    await settings.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(settings).not.toBeVisible()
  }
  await changeHistory('none')
  const excluded = await load(id)
  expect(excluded.session!.settings.toolHistoryMode).toBe('none')
  expect(excluded.runs).toEqual(before.runs)
  expect(excluded.toolGroups).toEqual(before.toolGroups)
  expect(excluded.preview?.ok && excluded.preview.value.messages.some(message => !!message.toolGroupId)).toBe(false)
  const input = await page.evaluate(({ id, version }) => window.chatsupiChat.previewInput({ type: 'generate', sessionId: id, version }), excluded.session!)
  expect(input.ok && input.excluded).toContainEqual(expect.objectContaining({ id: before.toolGroups[0].id, reason: '本会话设置为不带历史工具调用' }))
  toolThinking = ''; responsePlan = ['tool', 'answer']
  const sent = await edit(id, { type: 'send', text: '再检查一次文件' })
  if (sent.kind !== 'run') throw new Error('没有运行')
  const done = await finish(id, sent.id), next = done.runs[0], newCall = done.toolCalls.at(-1)!
  expect(next.status).toBe('succeeded')
  expect(next.requests).toHaveLength(2)
  expect(next.requests[0].payloadJson).not.toContain(oldCall.callId)
  expect(next.requests[0].payloadJson).not.toContain('上轮工具的公开思考')
  expect(next.requests[0].payloadJson).toContain(before.runs[0].text)
  expect(next.requests[1].payloadJson).toContain(newCall.callId)
  await changeHistory('selected')
  const restored = await load(id)
  expect(restored.preview?.ok && restored.preview.value.messages.filter(message => message.role === 'toolResult')).toHaveLength(2)
  expect(restored.toolGroups).toEqual(done.toolGroups)
})

test('已有失效位置直接显示并允许删除，恢复发送且不改写过去请求', async () => {
  const { id } = await setup(), before = await runWithApproval(id)
  await app.close()
  const changed = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/mutate-tool-profile.mjs'), profile, 'orphan-history', before.runs[0].id], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  expect(changed.status, changed.stderr).toBe(0)
  await launch()
  const orphaned = await load(id)
  expect(orphaned.preview?.ok).toBe(false)
  expect(orphaned.preview && !orphaned.preview.ok && orphaned.preview.error).toContain('工具历史的位置失效')
  await openSession(page, '工具验收会话')
  await openContextTools()
  const history = page.getByTestId('tool-history')
  await expect(history).toBeVisible(); await expect(history).toContainText('此历史阻止发送：原定位消息已删除或移入系统区')
  await history.getByRole('button', { name: '删除这条工具历史', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除工具历史？', exact: true }).getByRole('button', { name: '删除工具历史', exact: true }).click()
  await expect(history).toHaveCount(0)
  const repaired = await load(id)
  expect(repaired.preview?.ok).toBe(true); expect(repaired.toolCalls).toEqual(before.toolCalls); expect(repaired.runs).toEqual(before.runs)
  responsePlan = ['answer']
  const sent = await edit(id, { type: 'send', text: '恢复后的消息' }); if (sent.kind !== 'run') throw new Error('没有运行')
  expect((await finish(id, sent.id)).runs[0].status).toBe('succeeded')
  expect(requests.at(-1)?.messages.some((message) => message.role === 'tool')).toBe(false)
})

test('删除历史拒绝跨会话、过期版本和运行中修改，未知执行记录保留且可显式仅生成回答', async () => {
  const { id, entity } = await setup(), before = await runWithApproval(id), group = before.toolGroups[0]
  const other = await command({ type: 'session.create', entityId: entity.id, title: '其他会话' }); if (other.kind !== 'session') throw new Error('缺少会话')
  await expect(edit(other.id, { type: 'tool.group.delete', groupId: group.id })).rejects.toThrow('工具历史不属于此会话')
  await expect(command({ type: 'tool.group.delete', sessionId: id, version: before.session!.version - 1, groupId: group.id })).rejects.toThrow('会话已更新')
  responsePlan = ['tool', 'answer']
  const running = await edit(id, { type: 'generate' }); if (running.kind !== 'run') throw new Error('没有运行')
  await waiting(id)
  await expect(edit(id, { type: 'tool.group.delete', groupId: group.id })).rejects.toThrow('请先停止运行')
  await command({ type: 'stop', sessionId: id, runId: running.id }); await finish(id, running.id)
  expect((await load(id)).toolGroups.find((item) => item.id === group.id)).toEqual(group)
  await app.close()
  const changed = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/mutate-tool-profile.mjs'), profile, 'unknown', before.runs[0].id], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  expect(changed.status, changed.stderr).toBe(0)
  await launch()
  for (const history of (await load(id)).toolGroups) await edit(id, { type: 'tool.group.delete', groupId: history.id })
  const deleted = await load(id)
  expect(deleted.toolGroups).toHaveLength(0)
  await expect(edit(id, { type: 'tool.group.delete', groupId: group.id })).rejects.toThrow('工具历史不属于此会话或已删除')
  expect(deleted.toolCalls.some((call) => call.status === 'unknown')).toBe(true)
  expect((await load(id)).session!.version).toBe(deleted.session!.version)
  const count = requests.length
  const run = await edit(id, { type: 'regenerate', messageId: before.session!.messages.at(-1)!.id, allowTools: false }); if (run.kind !== 'run') throw new Error('没有运行')
  expect((await finish(id, run.id)).runs[0].status).toBe('succeeded')
  expect(requests).toHaveLength(count + 1); expect(requests.at(-1)?.tools ?? []).toHaveLength(0)
})

test('早期工具归属保留，历史请求可翻到 20 次之外', async () => {
  const { id } = await setup(), first = await runWithApproval(id)
  for (let i = 0; i < 21; i++) { const next = await edit(id, { type: 'generate' }); if (next.kind !== 'run') throw new Error('没有运行'); await finish(id, next.id) }
  const state = await load(id)
  const chat = await page.evaluate((id) => window.chatsupiChat.load(id), id)
  expect(chat).not.toHaveProperty('runs')
  expect(chat.executions).toHaveLength(22)
  expect(chat.executions[0]).not.toHaveProperty('inputJson')
  expect(chat.executions[0]).not.toHaveProperty('requests')
  await page.reload(); await openSession(page, '工具验收会话')
  await expect(page.locator(`[data-reply-id="${first.runs[0].replyId}"]`).getByTestId('tool-call')).toHaveCount(1)
  const firstPage = await page.evaluate((sessionId) => window.chatsupiChat.history({ sessionId, before: null }), id)
  const older = await page.evaluate(({ sessionId, before }) => window.chatsupiChat.history({ sessionId, before }), { sessionId: id, before: firstPage.next })
  expect(firstPage.runs).toHaveLength(20); expect(older.runs).toHaveLength(2); expect(older.next).toBeNull()
  expect(older.runs.at(-1)!.requests).toEqual(first.runs[0].requests)
  expect(new Set([...firstPage.runs, ...older.runs].map((run) => run.id)).size).toBe(22)
  const other = await command({ type: 'session.create', entityId: state.session!.entityId, title: '游标隔离' }); if (other.kind !== 'session') throw new Error('缺少会话')
  await expect(page.evaluate(({ sessionId, before }) => window.chatsupiChat.history({ sessionId, before }), { sessionId: other.id, before: firstPage.next })).rejects.toThrow('游标不属于此会话')
  await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
  await page.getByRole('button', { name: '历史请求', exact: true }).click()
  await expect(page.getByTestId('request-run')).toHaveCount(20)
  await page.getByRole('button', { name: '加载更早记录', exact: true }).click()
  await expect(page.getByTestId('request-run')).toHaveCount(22)
  await expect(page.getByRole('button', { name: '加载更早记录', exact: true })).toHaveCount(0)
  await expect(page.getByText('已显示全部 22 次运行。', { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('history-pagination.png'))
})

test('重新生成正常提供工具，旧尝试未知时也能重新读取并按原授权执行', async () => {
  const { id } = await setup(), first = await runWithApproval(id, true), replyId = first.session!.messages.at(-1)!.id
  const regenerate = async () => {
    responsePlan = ['answer']
    const run = await edit(id, { type: 'regenerate', messageId: replyId }); if (run.kind !== 'run') throw new Error('没有运行')
    return finish(id, run.id)
  }
  await regenerate()
  await edit(id, { type: 'tool.group', groupId: first.toolGroups[0].id, enabled: true, beforeMessageId: first.session!.messages[0].id })
  const next = await regenerate()
  expect(requests.at(-1)?.tools).toHaveLength(3); expect(next.toolCalls).toHaveLength(1)
  await app.close()
  const changed = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/mutate-tool-profile.mjs'), profile, 'unknown', first.runs[0].id], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  expect(changed.status, changed.stderr).toBe(0)
  await launch()
  await openSession(page, '工具验收会话')
  responsePlan = ['tool', 'answer']
  await page.locator(`[data-message-id="${replyId}"]`).hover()
  await page.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect.poll(async () => (await load(id)).runs[0].id).not.toBe(next.runs[0].id)
  const final = await finish(id, (await load(id)).runs[0].id)
  expect(final.runs[0].status).toBe('succeeded')
  expect(final.toolCalls[0].status).toBe('unknown')
  expect(final.toolCalls.at(-1)?.status).toBe('succeeded')
  expect(final.session!.messages.at(-1)!.id).toBe(replyId)
  expect(requests).toHaveLength(6)
})

test('v8 迁移从冻结输入恢复被重新生成覆盖的旧工具归属，不改写原请求', async () => {
  const { id } = await setup(), first = await runWithApproval(id), replyId = first.session!.messages.at(-1)!.id
  responsePlan = ['answer']
  const replacement = await edit(id, { type: 'regenerate', messageId: replyId }); if (replacement.kind !== 'run') throw new Error('没有运行')
  const before = await finish(id, replacement.id)
  await edit(id, { type: 'tool.group', groupId: before.toolGroups[0].id, enabled: true, beforeMessageId: before.session!.messages[0].id })
  await app.close()
  const result = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/executions-database.mjs'), profile, 'v8'], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  expect(result.status, result.stderr).toBe(0)
  await launch()
  const migrated = await load(id)
  expect(migrated.executions.every((run) => run.replyId === replyId)).toBe(true)
  expect(migrated.toolCalls[0].step).toBe(1)
  for (const run of migrated.runs) {
    const original = before.runs.find((item) => item.id === run.id)!
    expect(run.inputJson).toBe(original.inputJson)
    expect(run.requests).toEqual(original.requests.map((request) => ({ ...request, sources: null })))
  }
  await openSession(page, '工具验收会话')
  const owner = page.locator(`[data-reply-id="${replyId}"]`), requestCount = requests.length
  await expect(owner.getByTestId('reply-versions')).toHaveText('2 / 2')
  await expect(owner.getByTestId('tool-call')).toHaveCount(0)
  await owner.getByRole('button', { name: '上一个回复版本', exact: true }).click()
  await expect(owner.getByTestId('reply-versions')).toHaveText('1 / 2')
  await expect(owner.getByTestId('tool-call')).toHaveCount(1)
  await expect(page.getByTestId('chat-message').first().getByTestId('tool-call')).toHaveCount(0)
  expect((await load(id)).toolCalls).toEqual(migrated.toolCalls)
  expect(requests).toHaveLength(requestCount)
})

test('授权后执行文件工具并回填结果，重新生成不复用被替换回复的工具轮次', async () => {
  const { id } = await setup()
  const state = await runWithApproval(id, true)
  expect(state.runs[0].status).toBe('succeeded'); expect(state.runs[0].requests).toHaveLength(2)
  expect(state.toolCalls[0].status).toBe('succeeded'); expect(state.toolCalls[0].result).toContain('TOKEN_E2E_42')
  expect(state.toolGrants).toHaveLength(1); expect(state.toolGroups).toHaveLength(1)
  const target = state.session!.messages.at(-1)!
  const regen = await edit(id, { type: 'regenerate', messageId: target.id }); if (regen.kind !== 'run') throw new Error('运行创建失败')
  const updated = await finish(id, regen.id)
  expect(updated.runs[0].status).toBe('succeeded'); expect(updated.toolCalls).toHaveLength(2)
  expect(updated.toolCalls.at(-1)).toMatchObject({ status: 'succeeded', runId: regen.id })
  expect(requests[2].tools).toHaveLength(3)
  expect(requests[2].messages.some((message) => message.role === 'tool')).toBe(false)
  expect(requests[3].messages.some((message) => message.role === 'tool')).toBe(true)
  expect(JSON.stringify(requests[3].messages)).not.toContain(state.toolCalls[0].callId)
  expect(updated.session!.messages.at(-1)!.id).toBe(target.id)
  await app.close(); await launch()
  const recovered = await load(id)
  expect(recovered.toolCalls).toEqual(updated.toolCalls); expect(recovered.toolGroups).toEqual(updated.toolGroups)
  expect(recovered.toolGrants).toHaveLength(1)
})
test('预算随请求更新但不进入工具历史，清空预算后历史不带回旧提示', async () => {
  const { id } = await setup(), config = (await load()).global
  await command({ type: 'global.save', config: { ...config, runBudget: { requests: 2, calls: 1 } } })
  const state = await runWithApproval(id)
  expect(state.runs[0].status).toBe('succeeded'); expect(state.runs[0].requests).toHaveLength(2)
  for (const [index, request] of requests.entries()) {
    const payload = JSON.stringify(request)
    expect(payload.match(/\[本次运行预算\]/g)).toHaveLength(1)
    expect(payload).toContain(`模型请求已用 ${index + 1}/2 次（含本次请求）`)
    expect(payload).toContain(`工具调用已用 ${index}/1 次`)
    expect(state.runs[0].requests[index].payloadJson).toContain(`模型请求已用 ${index + 1}/2 次`)
  }
  expect(JSON.stringify(state.toolGroups)).not.toContain('[本次运行预算]')
  const next = (await load()).global; delete next.runBudget
  await command({ type: 'global.save', config: next })
  const generated = await edit(id, { type: 'generate' }); if (generated.kind !== 'run') throw new Error('无运行')
  expect((await finish(id, generated.id)).runs[0].status).toBe('succeeded')
  expect(JSON.stringify(requests.at(-1))).not.toContain('[本次运行预算]')
})

test('请求超限显示准确用量，运行期间修改预算只影响新运行，已有工具结果保留', async () => {
  const { id } = await setup(), config = (await load()).global
  await command({ type: 'global.save', config: { ...config, runBudget: { requests: 1 } } })
  await page.reload(); await openSession(page, '工具验收会话')
  const run = await edit(id, { type: 'send', text: '读取 note.txt' }); if (run.kind !== 'run') throw new Error('无运行')
  const call = await waiting(id)
  await command({ type: 'global.save', config: { ...(await load()).global, runBudget: { requests: 4 } } })
  await command({ type: 'tool.approve', sessionId: id, runId: run.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  const state = await finish(id, run.id)
  expect(state.runs[0].status).toBe('failed')
  expect(state.runs[0].error).toBe('模型请求已达 1/1 次，已停止。已发生的工具操作不会回滚。')
  expect(state.runs[0].requests).toHaveLength(1); expect(requests).toHaveLength(1)
  expect(JSON.parse(state.runs[0].inputJson).resolvedGlobal.runBudget).toEqual({ requests: 1 })
  expect(state.toolCalls[0].status).toBe('succeeded'); expect(state.toolCalls[0].result).toContain('TOKEN_E2E_42')
  await expect(page.getByText(/模型请求已达 1\/1 次，已停止。已发生的工具操作不会回滚。$/).filter({ visible: true })).toBeVisible()
  const resume = await edit(id, { type: 'resume', runId: run.id }); if (resume.kind !== 'run') throw new Error('无运行')
  const next = await finish(id, resume.id)
  expect(next.runs[0].status).toBe('succeeded'); expect(next.toolCalls).toHaveLength(1)
  expect(next.runs[0].requests[0].payloadJson).toContain('模型请求已用 1/4 次（含本次请求）')
})

test('聊天拒绝工具调用后，提前断言仅留生成记录，拒绝结果只回填本轮', async () => {
  const { id } = await setup()
  toolText = '已读取文件。'; answerText = '你未批准，文件没有被读取。'
  toolArgs = name => ({ ...fileArgs(name), end_turn: true })
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  const call = await waiting(id)
  expect(call.result).toBe('')
  const reason = '请只用对话里已有的资料。'
  await page.getByRole('textbox', { name: '拒绝理由（选填）' }).fill(`  ${reason}  `)
  await expect(page.getByRole('button', { name: '允许这次调用', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '拒绝调用', exact: true }).click()
  const result = await finish(id, call.runId)
  expect(result.toolCalls[0].status).toBe('denied')
  expect(result.toolCalls[0].result).not.toContain('合成工具资料')
  const denial = `用户未批准执行\n用户拒绝理由：${reason}`
  expect(JSON.parse(result.toolCalls[0].result).content).toContainEqual({ type: 'text', text: denial })
  expect(requests[1].messages).toContainEqual(expect.objectContaining({ role: 'tool', content: denial }))
  expect(result.toolGroups[0].enabled).toBe(false)
  const reply = result.session!.messages.at(-1)!
  expect(reply.text).toBe(answerText)
  expect(result.runSteps).toContainEqual(expect.objectContaining({ text: toolText, toolTextOmitted: true }))
  const owner = page.locator(`[data-message-id="${reply.id}"]`)
  await expect(owner.getByText(answerText)).toBeVisible()
  await expect(owner.getByText(toolText, { exact: true })).toHaveCount(0)
  responsePlan = ['answer']
  const sent = await edit(id, { type: 'send', text: '换个问题' })
  if (sent.kind !== 'run') throw new Error('没有运行')
  const next = await finish(id, sent.id)
  expect(next.runs[0].requests[0].payloadJson).not.toContain(call.callId)
  expect(next.runs[0].requests[0].payloadJson).not.toContain(reason)
})
test('取消授权等待释放运行锁，撤销授权不影响其他会话', async () => {
  const { id, entity } = await setup()
  await edit(id, { type: 'send', text: '读取 note.txt' }); const call = await waiting(id)
  await command({ type: 'tool.revoke', sessionId: id })
  const result = await finish(id, call.runId)
  expect(result.runs[0].status).toBe('cancelled'); expect(result.active).toHaveLength(0)
  expect(result.toolCalls[0].status).toBe('cancelled'); expect(requests).toHaveLength(1)
  const other = await command({ type: 'session.create', entityId: entity.id, title: '其他会话' }); if (other.kind !== 'session') throw new Error('缺少会话')
  expect((await load(other.id)).toolGrants).toHaveLength(0)
  await expect(command({ type: 'tool.approve', sessionId: other.id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: { duration: 'session', range: 'resource' } })).rejects.toThrow()
})
test('重试不发送被重试轮次各次尝试的工具结果，但保留更早历史', async () => {
  const { id } = await setup()
  const earlier = await runWithApproval(id, true)
  responsePlan = ['tool', 'failure']
  const original = await edit(id, { type: 'send', text: '重试问题' }); if (original.kind !== 'run') throw new Error('无运行')
  let result = await finish(id, original.id)
  const firstCall = result.toolCalls.at(-1)!
  responsePlan = ['tool', 'failure']
  const retry = await edit(id, { type: 'retry', runId: original.id }); if (retry.kind !== 'run') throw new Error('无运行')
  result = await finish(id, retry.id)
  const secondCall = result.toolCalls.at(-1)!
  const priorRequest = result.runs[0].requests[0].payloadJson
  expect(priorRequest).toContain(earlier.toolCalls[0].callId)
  expect(priorRequest).not.toContain(firstCall.callId)
  responsePlan = ['answer']
  const next = await edit(id, { type: 'retry', runId: retry.id }); if (next.kind !== 'run') throw new Error('无运行')
  result = await finish(id, next.id)
  const payload = result.runs[0].requests[0].payloadJson
  expect(payload).toContain('重试问题')
  expect(payload).toContain(earlier.toolCalls[0].callId)
  expect(payload).not.toContain(firstCall.callId)
  expect(payload).not.toContain(secondCall.callId)
  expect(result.toolCalls).toHaveLength(3)
  expect(result.runs[0].status).toBe('succeeded')
})
test('报错后可反复从断点继续，保留同批成功和拒绝的结果，不重复执行', async () => {
  const { id } = await setup(), session = (await load(id)).session!
  await edit(id, { type: 'session.settings', settings: { ...session.settings, toolHistoryMode: 'none' } })
  responsePlan = ['tool', 'failure']; batchSize = 2; toolNames = ['read_file', 'list_directory']
  const original = await edit(id, { type: 'send', text: '检查工作区' }); if (original.kind !== 'run') throw new Error('无运行')
  const allow = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: original.id, callId: allow.callId, approvalId: allow.approval!.id, decision: 'once' })
  const deny = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: original.id, callId: deny.callId, approvalId: deny.approval!.id, decision: 'deny' })
  const failed = await finish(id, original.id)
  expect(failed.runs[0].status).toBe('failed')
  expect(failed.toolGroups[0].enabled).toBe(false)
  expect(failed.generation.resume).toMatchObject({ runId: original.id, issue: null })
  responsePlan = ['tool', 'failure']; batchSize = 1
  const first = await edit(id, { type: 'resume', runId: original.id }); if (first.kind !== 'run') throw new Error('无续跑')
  const fresh = await waiting(id)
  expect(fresh.runId).toBe(first.id)
  await command({ type: 'tool.approve', sessionId: id, runId: first.id, callId: fresh.callId, approvalId: fresh.approval!.id, decision: 'once' })
  const failedAgain = await finish(id, first.id)
  expect(failedAgain.runs[0].status).toBe('failed')
  await page.reload(); await openSession(page, '工具验收会话')
  await page.getByLabel('输入消息').fill('保留输入框草稿')
  await page.getByRole('button', { name: '预览断点续跑的上下文', exact: true }).click()
  const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
  await preview.getByRole('button', { name: /工具定义与历史/ }).click()
  await expect(preview.getByText('第 1 组工具记录')).toBeVisible()
  await page.keyboard.press('Escape')
  responsePlan = ['answer']
  await page.getByRole('button', { name: '从断点继续', exact: true }).click()
  await expect.poll(async () => (await load(id)).runs[0].status).toBe('succeeded')
  const state = await load(id)
  expect(state.runs[0]).toMatchObject({ trigger: 'resume', retriedRunId: first.id, replyId: failed.runs[0].replyId })
  expect(state.runs[0].requests).toHaveLength(1)
  const priorPayload = failedAgain.runs[0].requests[0].payloadJson
  const payload = state.runs[0].requests[0].payloadJson
  for (const input of [priorPayload, payload]) {
    expect(input).toContain(allow.callId); expect(input).toContain(deny.callId)
    expect(input).toContain('用户未批准执行'); expect(input).not.toContain('保留输入框草稿')
  }
  expect(priorPayload).not.toContain(fresh.callId)
  expect(payload).toContain(fresh.callId)
  expect(state.toolCalls).toEqual(failedAgain.toolCalls)
  expect(state.toolCalls.slice(0, 2)).toEqual(failed.toolCalls)
  expect(state.runs.find(run => run.id === original.id)?.requests).toEqual(failed.runs[0].requests)
  await expect(page.getByLabel('输入消息')).toHaveValue('保留输入框草稿')
})

test('主动停止后从工具断点继续，采用已完成的文字且不追加重复回复', async () => {
  const { id } = await setup()
  responsePlan = ['tool', 'answer']; holdAfterTool = '没完成的思考片段'; toolText = '先检查工作区。'
  const start = await edit(id, { type: 'send', text: '检查工作区' }); if (start.kind !== 'run') throw new Error('无运行')
  const call = await waiting(id)
  await command({ type: 'tool.approve', sessionId: id, runId: start.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  await expect.poll(async () => (await load(id)).active[0]?.phase).toBe('thinking')
  await command({ type: 'stop', sessionId: id, runId: start.id })
  const stopped = await finish(id, start.id), partial = stopped.session!.messages.at(-1)!
  expect(partial).toMatchObject({ text: toolText, status: 'cancelled' })
  holdAfterTool = false; responsePlan = ['answer']
  const resumed = await edit(id, { type: 'resume', runId: start.id }); if (resumed.kind !== 'run') throw new Error('无续跑')
  const final = await finish(id, resumed.id)
  expect(final.session!.messages).toHaveLength(stopped.session!.messages.length)
  expect(final.session!.messages.at(-1)).toMatchObject({ id: partial.id, text: `${toolText}\n\n${answerText}`, status: 'complete' })
  expect(final.toolCalls).toEqual(stopped.toolCalls)
  expect(final.runs[0].requests[0].payloadJson).toContain(call.callId)
  expect(final.runs[0].requests[0].payloadJson).not.toContain('没完成的思考片段')
  expect(final.toolGroups[0].beforeMessageId).toBe(partial.id)
})

test('纯工具实例独立纳入、逐项停用、移除后保留记录与入口但撤销授权', async () => {
  const { id } = await setup(); let state = await runWithApproval(id, true)
  for (const tool of state.tools) await edit(id, { type: 'tool.state', key: tool.key, enabled: false })
  state = await load(id); expect(state.tools.every((tool) => !tool.enabled)).toBe(true)
  const run = await edit(id, { type: 'generate' }); if (run.kind !== 'run') throw new Error('无运行')
  state = await finish(id, run.id); expect(requests.at(-1)?.tools ?? []).toHaveLength(0)
  const entity = state.entities.find((entity) => entity.id === state.session!.entityId)!
  const removed = entity.instances.find((instance) => instance.moduleId === 'file-tools')!
  await command({ type: 'entity.save', ...entity, instances: entity.instances.filter((instance) => instance !== removed), confirmedRemovedIds: [removed.instanceId], confirmedSessionIds: [id] })
  state = await load(id); expect(state.tools).toHaveLength(0); expect(state.toolGrants).toHaveLength(0); expect(state.toolCalls).toHaveLength(1)
  await page.reload(); await openSession(page, '工具验收会话')
  await openContextTools()
  const toolEditor = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
  await toolEditor.getByText('工具历史的上下文参与与位置', { exact: true }).click()
  await expect(toolEditor.getByTestId('tool-history')).toHaveCount(1)
  await toolEditor.getByRole('button', { name: '删除这条工具历史', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除工具历史？', exact: true }).getByRole('button', { name: '删除工具历史', exact: true }).click()
  await expect(toolEditor.getByTestId('tool-history')).toHaveCount(0)
  await toolEditor.getByText('全部执行记录 · 1 次调用', { exact: true }).click()
  await expect(toolEditor.getByTestId('tool-call')).toHaveCount(1)
  await toolEditor.getByRole('button', { name: '关闭会话工具与记录', exact: true }).click()
  await expect(contextTools()).toBeVisible()
  const current: Entity = state.entities.find((entity) => entity.id === state.session!.entityId)!
  const added = { ...removed, instanceId: randomUUID() }
  await command({ type: 'entity.save', ...current, instances: [...current.instances, added], confirmedRemovedIds: [], confirmedSessionIds: [] })
  expect((await load(id)).tools).toHaveLength(0)
  await edit(id, { type: 'module.include', instanceId: added.instanceId })
  expect((await load(id)).tools).toHaveLength(3); expect((await load(id)).toolGrants).toHaveLength(0)
})
test('界面装配两个工具模块、独立纳入、逐项开关及批准调用', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  await page.reload()
  await page.getByRole('button', { name: '空白实体', exact: true }).click()
  await page.locator('[role="radio"][data-preset-id="assistant"]').click()
  await page.getByRole('button', { name: '创建实体与会话', exact: true }).click()
  await openEntityModules(page)
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('button', { name: '添加文件工具', exact: true }).click()
  await page.getByRole('button', { name: '添加模块', exact: true }).click()
  await page.getByRole('button', { name: '添加Web 工具', exact: true }).click()
  await page.getByRole('combobox', { name: '搜索后端', exact: true }).selectOption('exa')
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '上下文与工具' }).click()
  await page.getByLabel('本会话工作目录', { exact: true }).fill(directory)
  await page.getByRole('button', { name: '保存会话设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openContextTools()
  await page.getByRole('button', { name: '纳入当前会话', exact: true }).first().click()
  await expect(page.getByRole('button', { name: '纳入当前会话', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '纳入当前会话', exact: true }).click()
  await expect(page.getByRole('button', { name: '纳入当前会话', exact: true })).toHaveCount(0)
  const searchToggle = page.getByRole('dialog').getByRole('checkbox', { name: /^网页搜索/ })
  await searchToggle.click()
  await expect(searchToggle).not.toBeChecked()
  await expect(page.getByRole('dialog').getByText('有效工具：读取文本文件、列出目录、搜索目录内文本、读取网页', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭会话工具与记录', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByLabel('输入消息').fill('读取 note.txt'); await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByRole('button', { name: '本会话允许读取整个工作目录内的文本文件' }).click()
  await expect(page.getByTestId('chat-message').last()).toContainText('TOKEN_E2E_42')
  const id = (await load()).sessions[0].id
  const state = await load(id)
  expect(state.toolGrants).toHaveLength(1)
  expect(state.toolCalls[0].status).toBe('succeeded')
  expect(state.tools.find((tool) => tool.name === 'web_search')?.enabled).toBe(false)
})

test('搜索服务双凭据加密保存与清除，不回传明文', async () => {
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  const defaultConnection = settings.getByRole('button', { name: /新会话默认/ })
  await defaultConnection.click()
  await settings.getByRole('region', { name: /^模型配置 / }).first().getByRole('button', { expanded: false }).click()
  const modelName = settings.getByLabel('模型配置名称', { exact: true }).first()
  const originalName = await modelName.inputValue()
  await modelName.fill('尚未保存的模型名称')
  await settings.getByRole('button', { name: '网络工具', exact: true }).click()
  const webProxy = settings.getByLabel('网页工具代理', { exact: true }), proxyUrl = 'http://127.0.0.1:7890'
  await webProxy.fill(proxyUrl)
  const tavily = settings.getByRole('region', { name: 'Tavily', exact: true }), exa = settings.getByRole('region', { name: 'Exa', exact: true })
  const searchKey = tavily.getByLabel('Tavily API Key'), exaKey = exa.getByLabel('Exa API Key')
  await expect(searchKey).toHaveAttribute('type', 'password')
  await searchKey.fill('synthetic-tavily-private-key'); await exaKey.fill('synthetic-exa-private-key')
  await tavily.getByRole('button', { name: '保存搜索 Key' }).click()
  await expect(searchKey).toHaveValue(''); await expect(exaKey).toHaveValue('synthetic-exa-private-key')
  await expect(settings.getByText('凭据尚未保存', { exact: false })).toBeVisible()
  await exa.getByRole('button', { name: '保存搜索 Key' }).click(); await expect(exaKey).toHaveValue('')
  const state = await load()
  expect(state.global.webProxyUrl).toBeUndefined()
  expect(state.searchCredentials).toEqual({ tavily: true, exa: true })
  expect(JSON.stringify(state)).not.toContain('private-key')
  expect(state.global.models.find((model) => model.id === state.global.defaultModelProfileId)!.name).toBe(originalName)

  await searchKey.fill('synthetic-unsaved-search-key')
  await settings.getByRole('button', { name: '模型配置', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的凭据？', exact: true }).getByRole('button', { name: '继续编辑', exact: true }).click()
  await expect(searchKey).toHaveValue('synthetic-unsaved-search-key')
  await settings.getByRole('button', { name: '模型配置', exact: true }).click()
  await page.getByRole('alertdialog', { name: '放弃未保存的凭据？', exact: true }).getByRole('button', { name: '放弃输入', exact: true }).click()
  await defaultConnection.click()
  await settings.getByRole('region', { name: /^模型配置 / }).first().getByRole('button', { expanded: false }).click()
  await expect(modelName).toHaveValue('尚未保存的模型名称')
  await settings.getByRole('button', { name: '网络工具', exact: true }).click()
  await expect(searchKey).toHaveValue('')
  await expect(webProxy).toHaveValue(proxyUrl)
  await settings.getByRole('button', { name: '保存并继续', exact: true }).click()
  await expect.poll(async () => (await load()).global.webProxyUrl).toBe(proxyUrl)
  await captureWindow(app, test.info().outputPath('global-search-settings.png'))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 640))
  await page.setViewportSize({ width: 480, height: 640 })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(480)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('global-search-settings-480.png'))
  await settings.getByRole('button', { name: '取消', exact: true }).click()

  await page.reload()
  await page.getByRole('button', { name: '打开导航', exact: true }).click()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await settings.getByRole('button', { name: '设置分类', exact: true }).click()
  await settings.getByRole('button', { name: '网络工具', exact: true }).click()
  for (const region of [exa, tavily]) {
    await expect(region.getByText('已加密保存，不回传明文', { exact: true })).toBeVisible()
    await expect(region.locator('input[type=password]')).toHaveValue('')
  }
  await tavily.getByRole('button', { name: '删除已保存 Key', exact: true }).click()
  await page.getByRole('alertdialog', { name: '删除搜索凭据？', exact: true }).getByRole('button', { name: '删除 Key', exact: true }).click()
  await expect(settings.getByText('尚未配置', { exact: true })).toBeVisible()
  expect((await load()).searchCredentials).toEqual({ tavily: false, exa: true })
  await expect(webProxy).toHaveValue(proxyUrl)
  await webProxy.clear()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(settings).not.toBeVisible()
  expect((await load()).global.webProxyUrl).toBeUndefined()
})
test('执行中断记录标为未知且不自动重放', async () => {
  const { id } = await setup(); const state = await runWithApproval(id)
  const mutate = (mode: string, runId = '') => {
    const executable = createRequire(import.meta.url)('electron') as string
    const result = spawnSync(executable, [resolve('tests/fixtures/mutate-tool-profile.mjs'), profile, mode, runId], { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    expect(result.status, result.stderr).toBe(0)
  }
  await app.close(); mutate('unknown', state.runs[0].id); await launch()
  const interrupted = await load(id)
  expect(interrupted.toolCalls[0].status).toBe('unknown'); expect(requests).toHaveLength(2)
  expect((await load(id)).runs[0].status).toBe('interrupted')
  expect((await load(id)).generation.resume?.issue).toContain('有工具结果未知')
  await expect(edit(id, { type: 'resume', runId: state.runs[0].id })).rejects.toThrow('有工具结果未知')
  expect((await load(id)).session!.messages).toEqual(state.session!.messages)
  expect((await load(id)).tools).toHaveLength(3)
  expect(requests).toHaveLength(2)
  await openSession(page, '工具验收会话')
  const card = page.getByTestId('tool-call')
  await expect(card.locator('.tool-status')).toHaveText('结果未知，需核实')
  await expect(card.locator('.tool-heading')).toHaveAttribute('aria-expanded', 'false')
  await expect(card.getByText('外部操作可能已经发生，请先核实，不要直接重做。', { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('execution-unknown-warning.png'))
  responsePlan = ['answer']
  const messageId = state.session!.messages.at(-1)!.id
  const replacement = await edit(id, { type: 'regenerate', messageId })
  if (replacement.kind !== 'run') throw new Error('未启动替换')
  const done = await finish(id, replacement.id)
  expect(done.session!.messages.at(-1)?.runId).toBe(replacement.id)
  const row = page.locator(`[data-message-id="${messageId}"]`)
  const warning = row.getByRole('alert').filter({ hasText: '此前尝试 #1：有工具结果未知' })
  await expect(warning).toBeVisible()
  await expect(row.getByTestId('tool-call')).toHaveCount(0)
  expect(done.toolCalls).toEqual(interrupted.toolCalls)
  await captureWindow(app, test.info().outputPath('previous-unknown-warning.png'))

  const background = await darkBackground()
  await command({ type: 'global.save', config: { ...done.global, appearance: { theme: 'dark', background } } })
  await edit(id, { type: 'session.settings', settings: { ...done.session!.settings, replyDisplayMode: 'body-first' } })
  await page.reload(); await openSession(page, '工具验收会话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(480, 680))
  const close = warning.getByRole('button', { name: '关闭尝试 #1 的工具结果未知提醒' })
  await close.scrollIntoViewIfNeeded(); await expect(close).toBeInViewport()
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('previous-unknown-narrow.png'))
  await close.press('Enter'); await expect(warning).toHaveCount(0)
  await expect(row.getByText(answerText, { exact: true })).toBeVisible()
  expect((await load(id)).toolCalls).toEqual(interrupted.toolCalls)
  expect(requests).toHaveLength(3)

  responsePlan = ['tool', 'answer']
  const next = await runWithApproval(id)
  await app.close(); mutate('unknown', next.session!.messages.at(-1)!.runId!); await launch()
  await openSession(page, '工具验收会话')
  const restored = page.locator(`[data-message-id="${messageId}"]`)
  await expect(restored.getByText(answerText, { exact: true })).toBeVisible()
  await expect(restored.getByRole('alert')).toHaveCount(0)
  const fresh = page.getByRole('alert').filter({ hasText: '本次尝试 #1：有工具结果未知' })
  await expect(fresh).toBeVisible()
  await fresh.getByRole('button', { name: /关闭尝试/ }).click()
  await expect(fresh).toHaveCount(0)
  await expect(page.getByTestId('tool-call').locator('.tool-status')).toHaveText('结果未知，需核实')
  expect((await load(id)).generation.resume?.issue).toContain('有工具结果未知')
})

test('运行中撤销本轮规则后，同批后续调用重新询问，已批准的调用保留原授权', async () => {
  const { id } = await setup()
  await page.reload(); await openSession(page, '工具验收会话')
  batchSize = 3; toolNames = ['read_file', 'list_directory', 'read_file']
  await sendInChat('查阅、列目录再查阅')
  const first = await waiting(id)
  await page.getByRole('button', { name: '本轮允许读取此文件', exact: true }).click()
  const list = await waiting(id)
  expect(list.name).toBe('list_directory')
  const before = await load(id), grant = before.toolGrants[0]
  expect(grant).toMatchObject({ duration: 'run', effect: 'allow' })
  expect(before.toolCalls[0].authorization).toMatchObject({ source: 'granted', grant })
  await command({ type: 'tool.revoke', sessionId: id, grantId: grant.id })
  await expect(command({ type: 'tool.revoke', sessionId: id, grantId: grant.id })).rejects.toThrow('授权已失效')
  await command({ type: 'tool.approve', sessionId: id, runId: list.runId, callId: list.callId, approvalId: list.approval!.id, decision: 'once' })
  const last = await waiting(id)
  expect(last).toMatchObject({ runId: first.runId, name: 'read_file' })
  await page.getByRole('button', { name: '本轮拒绝此工具', exact: true }).click()
  const done = await finish(id, first.runId)
  expect(done.toolGrants).toEqual([])
  // 同批先逐项审批再执行，撤销规则不追溯已批准的首次读取。
  expect(done.toolCalls[0]).toMatchObject({ callId: first.callId, status: 'succeeded', result: expect.stringContaining('TOKEN_E2E_42') })
  expect(done.toolCalls[0].authorization).toEqual(before.toolCalls[0].authorization)
  expect(done.toolCalls.at(-1)).toMatchObject({ status: 'denied', authorization: { grant: { effect: 'deny', duration: 'run' } } })
})

test('文件授权限定路径，本轮拒绝优先于已保存授权且不影响下一轮', async () => {
  const { id } = await setup()
  const saved = await runWithApproval(id, true)
  const grant = saved.toolGrants[0]
  expect(grant.scope).toContain('note.txt')
  await writeFile(join(directory, 'other.txt'), '未放行的内容')
  let index = 0
  batchSize = 3; toolNames = ['read_file', 'read_file', 'list_directory']
  toolArgs = name => index++ === 0 ? { path: 'other.txt' } : fileArgs(name)
  responsePlan = ['tool', 'answer']
  await edit(id, { type: 'send', text: '检查剩余资料' })
  const other = await waiting(id)
  expect(other.args).toMatchObject({ path: 'other.txt' })
  await command({ type: 'tool.approve', sessionId: id, runId: other.runId, callId: other.callId, approvalId: other.approval!.id, decision: 'deny-run' })
  const list = await waiting(id)
  expect(list.name).toBe('list_directory')
  const rule = (await load(id)).toolGrants.find(g => g.effect === 'deny')!
  expect(rule.duration).toBe('run')
  await command({ type: 'tool.approve', sessionId: id, runId: list.runId, callId: list.callId, approvalId: list.approval!.id, decision: 'once' })
  const done = await finish(id, list.runId)
  expect(done.toolGrants).toEqual([grant])
  expect(done.toolCalls.slice(-3)).toMatchObject([
    { status: 'denied', authorization: { source: 'granted', grant: rule } },
    { status: 'denied', authorization: { source: 'blocked', grant: rule } },
    { status: 'succeeded', authorization: { source: 'once' } },
  ])
  expect(JSON.stringify(requests)).not.toContain('未放行的内容')
  batchSize = 1; responsePlan = ['tool', 'answer']
  const next = await edit(id, { type: 'send', text: '重新读原来的资料' })
  if (next.kind !== 'run') throw new Error('未开始运行')
  expect((await finish(id, next.id)).toolCalls.at(-1)).toMatchObject({ status: 'succeeded', authorization: { source: 'reused', grant } })
})

test('同一聊天连接切换模型可复用授权，同地址的另一连接仍须批准，历史结果单独管理', async () => {
  const { id } = await setup(), saved = await runWithApproval(id, true)
  const config = saved.global, model = config.models.find(m => m.id === saved.session!.settings.modelProfileId)!
  const sibling = { ...model, id: randomUUID(), name: '同连接其他模型', modelId: 'other-model' }
  await command({ type: 'global.save', config: { ...config, models: [...config.models, sibling] } })
  await edit(id, { type: 'session.settings', settings: { ...saved.session!.settings, modelProfileId: sibling.id } })
  responsePlan = ['tool', 'answer']
  const run = await edit(id, { type: 'send', text: '继续查阅' })
  if (run.kind !== 'run') throw new Error('未开始运行')
  expect((await finish(id, run.id)).toolCalls.at(-1)?.authorization).toMatchObject({ source: 'reused', grant: saved.toolGrants[0] })
  await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null }, id)
  responsePlan = ['tool', 'answer']
  await edit(id, { type: 'send', text: '换连接继续' })
  const call = await waiting(id)
  expect((await load(id)).toolConnectionKey).not.toBe(saved.toolGrants[0].connectionKey)
  expect(JSON.stringify(requests.at(-1)?.messages.filter(m => m.role === 'tool'))).toContain('合成工具资料')
  await command({ type: 'tool.approve', sessionId: id, runId: call.runId, callId: call.callId, approvalId: call.approval!.id, decision: 'deny' })
  expect((await finish(id, call.runId)).toolGrants).toEqual(saved.toolGrants)
})

test('改变会话目录撤销文件授权，其他会话不继承目录或授权', async () => {
  const { id, entity } = await setup()
  const original = await runWithApproval(id, true)
  expect(original.toolGrants).toHaveLength(1)
  await edit(id, { type: 'tool.state', key: original.tools.find((tool) => tool.name === 'list_directory')!.key, enabled: false })
  const nextDirectory = join(profile, 'second-workspace'); await mkdir(nextDirectory)
  const current = (await load(id)).session!
  await command({ type: 'session.settings', sessionId: id, version: current.version, settings: { ...current.settings, workspaceDirectory: nextDirectory } })
  const changed = await load(id)
  expect(changed.toolGrants).toHaveLength(0); expect(changed.toolCalls).toEqual(original.toolCalls)
  expect(changed.tools[0].key).not.toBe(original.tools[0].key)
  expect(changed.tools.filter((tool) => !tool.enabled).map((tool) => tool.name)).toEqual(['list_directory'])
  const created = await command({ type: 'session.create', entityId: entity.id, title: '独立目录' })
  if (created.kind !== 'session') throw new Error('缺少会话')
  const other = await load(created.id)
  expect(other.session!.settings.workspaceDirectory).toBeNull(); expect(other.toolGrants).toHaveLength(0)
  expect(other.tools.every((tool) => tool.issue !== null)).toBe(true)
  expect(other.tools.every((tool) => tool.enabled)).toBe(true)
})

for (const action of ['stop', 'revoke', 'deny'] as const) test(`配置文件损坏不阻止活动运行的 ${action}`, async () => {
  const { id } = await setup()
  const started = await edit(id, { type: 'send', text: '读取 note.txt' }); if (started.kind !== 'run') throw new Error('没有运行')
  const call = await waiting(id), file = join(profile, 'config', 'global', 'config.json'), original = await readFile(file, 'utf8')
  await writeFile(file, 'invalid JSON')
  try {
    if (action === 'stop') await command({ type: 'stop', sessionId: id, runId: started.id })
    else if (action === 'revoke') await command({ type: 'tool.revoke', sessionId: id })
    else await command({ type: 'tool.approve', sessionId: id, runId: started.id, callId: call.callId, approvalId: call.approval!.id, decision: 'deny' })
  } finally { await writeFile(file, original) }
  const state = await finish(id, started.id)
  expect(state.toolCalls[0].status).toBe(action === 'deny' ? 'denied' : 'cancelled')
  expect(state.toolCalls[0].result).not.toContain('合成工具资料')
})


test('网页读取按公网和内网分别授权，重启保留且可单独撤销', async () => {
  const { id } = await setup()
  const state = await load(id)
  const entity = state.entities.find((item) => item.id === state.session!.entityId)!
  const web = { instanceId: randomUUID(), moduleId: 'web-tools', name: 'Web 工具', configVersion: 1, config: { provider: 'tavily', search: true, fetch: true }, enabled: true }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, web], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await edit(id, { type: 'module.include', instanceId: web.instanceId })
  await command({ type: 'search.key', provider: 'tavily', key: 'synthetic-test-key' })
  await page.reload(); await openSession(page, '工具验收会话')

  // 缺少快照的续读在工具内结束，不向真实网站发请求。错误表明调用已获准执行。
  const webFetch = (url: string) => ({ url, offset: 1 })
  const requestApproval = async (name: 'web_fetch' | 'web_search', args: object) => {
    toolNames = [name]; toolArgs = () => args; responsePlan = ['tool', 'answer']
    await sendInChat('合成网络授权验收')
    const call = await waiting(id)
    expect(call.name).toBe(name)
    return call
  }
  const readPage = async (url: string, sessionId = id) => {
    toolNames = ['web_fetch']; toolArgs = () => webFetch(url); responsePlan = ['tool', 'answer']
    const result = await edit(sessionId, { type: 'send', text: '合成网络授权验收' })
    if (result.kind !== 'run') throw new Error('运行创建失败')
    return result.id
  }
  const callAfterFinish = async (sessionId: string, runId: string) => (await finish(sessionId, runId)).toolCalls.find((call) => call.runId === runId)
  const approvalButton = (name: string) => page.getByTestId('tool-call').getByRole('button', { name, exact: true })
  const allSites = '本会话允许读取所有公网网页'

  const { runId: siteRun } = await requestApproval('web_fetch', webFetch('http://100.64.0.42:8080/tutorial'))
  await expect(approvalButton('允许这次调用')).toBeVisible()
  await approvalButton('本会话允许读取所有内网/本机网页').click()
  expect(await callAfterFinish(id, siteRun)).toMatchObject({ status: 'failed', result: expect.stringContaining('续读需要') })
  expect((await load(id)).toolGrants).toHaveLength(1)

  const { runId: wideRun } = await requestApproval('web_fetch', webFetch('https://1.1.1.1/article'))
  await expect(page.getByText('读取公网网页，读取结果会发送给当前模型。', { exact: true })).toBeVisible()
  await approvalButton(allSites).click()
  expect(await callAfterFinish(id, wideRun)).toMatchObject({ status: 'failed', result: expect.stringContaining('续读需要') })
  expect((await load(id)).toolGrants).toHaveLength(2)

  await app.close(); await launch(); await openSession(page, '工具验收会话')
  const thirdUrl = 'https://8.8.8.8/article'
  const third = await readPage(thirdUrl)
  expect(await callAfterFinish(id, third)).toMatchObject({ status: 'failed', result: expect.stringContaining('续读需要') })
  const local = await readPage('http://127.0.0.1/')
  expect(await callAfterFinish(id, local)).toMatchObject({ status: 'failed', result: expect.stringContaining('续读需要') })

  const searchCall = await requestApproval('web_search', { query: '合成搜索查询' })
  const search = searchCall.runId
  await expect(approvalButton('允许这次调用')).toBeVisible()
  await expect(approvalButton(allSites)).toHaveCount(0)
  await expect(approvalButton('本会话允许搜索相同关键词')).toBeVisible()
  await expect(approvalButton('本会话允许使用 tavily 搜索任意关键词')).toBeVisible()
  await expect(command({ type: 'tool.approve', sessionId: id, runId: search, callId: searchCall.callId, approvalId: searchCall.approval!.id, decision: { duration: 'entity', range: 'all' } })).rejects.toThrow('此工具不支持')
  await approvalButton('拒绝调用').click()
  await finish(id, search)

  const other = await command({ type: 'session.create', entityId: entity.id, title: '另一会话' })
  if (other.kind !== 'session') throw new Error('会话创建失败')
  const otherRun = await readPage(thirdUrl, other.id)
  const otherCall = await waiting(other.id)
  expect(otherCall.runId).toBe(otherRun)
  await command({ type: 'tool.approve', sessionId: other.id, runId: otherRun, callId: otherCall.callId, approvalId: otherCall.approval!.id, decision: 'deny' })
  await finish(other.id, otherRun)

  await openSession(page, '工具验收会话')
  await openContextTools()
  const dialog = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
  const broad = dialog.getByTestId('tool-grant').filter({ hasText: '读取所有公网网页' })
  await broad.getByRole('button', { name: /^撤销授权：/ }).click()
  await expect(dialog.getByTestId('tool-grant')).toHaveCount(1)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()

  const { runId: finalRun } = await requestApproval('web_fetch', webFetch(thirdUrl))
  await approvalButton('允许这次调用').click()
  expect(await callAfterFinish(id, finalRun)).toMatchObject({ status: 'failed', result: expect.stringContaining('续读需要') })
  expect((await load(id)).toolGrants).toHaveLength(1)
})

test('工具与授权弹窗支持明细展示、单条撤销、待授权直审、设置快捷跳转，历史请求与生成记录清晰可读', async () => {
  const { id } = await setup()
  const state0 = await load(id)
  const entity = state0.entities.find((item) => item.id === state0.session!.entityId)!
  const webInstance = { instanceId: randomUUID(), moduleId: 'web-tools', name: 'Web 工具', configVersion: 1, config: { provider: 'tavily', search: true, fetch: true }, enabled: true }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, webInstance], confirmedRemovedIds: [], confirmedSessionIds: [] })
  await edit(id, { type: 'module.include', instanceId: webInstance.instanceId })

  // 先保存一条仅限 note.txt 的读取授权。
  responsePlan = ['tool', 'answer']
  const first = await runWithApproval(id, true)
  expect(first.toolGrants).toHaveLength(1)

  // 通过界面验证：已保存授权明细、单条撤销、工具未配置快捷跳转、以及生成记录与历史请求检查器
  await page.reload()
  await openSession(page, '工具验收会话')

  // 1. 生成记录弹窗：顶部总览、状态徽章、Token/耗时与关闭页脚
  const replyCard = page.getByTestId('chat-message').last()
  await replyCard.hover()
  await replyCard.getByRole('button', { name: '消息操作', exact: true }).click()
  await replyCard.getByRole('button', { name: '生成记录', exact: true }).click()
  const recordsDialog = page.getByRole('dialog', { name: '生成记录', exact: true })
  await expect(recordsDialog).toContainText('共 1 次尝试')
  await expect(recordsDialog).toContainText('当前采用')
  await captureWindow(app, test.info().outputPath('generation-records-polished.png'))
  await recordsDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(recordsDialog).toHaveCount(0)

  // 2. 历史请求弹窗：状态筛选、去裸 UUID、请求摘要头与复制按钮
  await page.getByRole('button', { name: '更多会话操作', exact: true }).click()
  await page.getByRole('button', { name: '历史请求', exact: true }).click()
  const historyDialog = page.getByRole('dialog', { name: '历史请求 · 只读', exact: true })
  await expect(historyDialog.getByTestId('request-run')).toHaveCount(1)
  await historyDialog.getByText('实际请求字段 #1').click()
  const firstRequest = historyDialog.locator('details.request-details').filter({ has: page.getByText('实际请求字段 #1', { exact: true }) })
  await firstRequest.getByLabel('请求来源').selectOption({ label: '读取文本文件' })
  await expect(firstRequest.getByLabel('tools[0]', { exact: true })).toContainText('read_file')
  await firstRequest.getByText('原始请求 JSON', { exact: true }).click()
  await expect(firstRequest.getByRole('button', { name: '复制 JSON', exact: true })).toBeVisible()
  await historyDialog.getByText('实际请求字段 #2', { exact: true }).click()
  const secondRequest = historyDialog.locator('details.request-details').filter({ has: page.getByText('实际请求字段 #2', { exact: true }) })
  await secondRequest.getByLabel('请求来源').selectOption({ label: '第 1 组工具记录' })
  await expect(secondRequest.getByLabel('messages[3]', { exact: true })).toContainText('TOKEN_E2E_42')
  await captureWindow(app, test.info().outputPath('request-history-polished.png'))
  await historyDialog.getByRole('button', { name: '未成功或异常（0）', exact: true }).click()
  await expect(historyDialog).toContainText('当前筛选条件下没有运行记录。')
  await historyDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(historyDialog).toHaveCount(0)

  // 3. 工具与授权弹窗：授权明细展示、单条撤销、以及 Web 工具未配置快捷跳转全局设置
  await openContextTools()
  const toolDialog = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
  const grantRow = toolDialog.getByTestId('tool-grant')
  await expect(grantRow).toHaveCount(1)
  await expect(grantRow).toContainText('读取文本文件')
  await expect(grantRow).toContainText(directory)
  await captureWindow(app, test.info().outputPath('tools-grants-polished.png'))

  // 单条撤销后授权归零，再发起读取会重新要求授权
  await grantRow.getByRole('button', { name: /^撤销授权：/ }).click()
  await expect(toolDialog.getByTestId('tool-grant')).toHaveCount(0)
  expect((await load(id)).toolGrants).toHaveLength(0)

  // 快捷跳转到网络工具全局设置
  await toolDialog.getByRole('button', { name: '前往网络工具设置', exact: true }).click()
  const globalDialog = page.getByRole('dialog', { name: '全局设置', exact: true })
  await expect(globalDialog).toBeVisible()
  await expect(globalDialog.getByLabel('Tavily API Key', { exact: true })).toBeVisible()
  await globalDialog.getByRole('button', { name: '关闭全局设置', exact: true }).click()
  await expect(globalDialog).toBeHidden()

  // 撤销单条授权后，下一次读取确实会重新弹出实时审批卡，并且可在「会话工具与记录」顶部待授权区直接审批
  responsePlan = ['tool', 'answer']
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  const pending = await waiting(id)
  await expect(contextTools().getByText('待授权', { exact: true })).toBeVisible()
  await contextTools().click()
  const approvalDialog = page.getByRole('dialog', { name: '会话工具与记录', exact: true })
  const pendingSection = approvalDialog.getByRole('region', { name: '等待授权的工具请求', exact: true })
  await expect(pendingSection).toBeVisible()
  await expect(pendingSection).toContainText('需要你授权执行：读取文本文件')
  await captureWindow(app, test.info().outputPath('tools-pending-approval.png'))
  await pendingSection.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await finish(id, pending.runId)
  await expect(approvalDialog.getByRole('region', { name: '等待授权的工具请求', exact: true })).toHaveCount(0)
  await approvalDialog.getByRole('button', { name: '关闭', exact: true }).click()
})

test('删除断点续跑的回复前提示记忆回滚，确认后恢复断点前写入的条目', async () => {
  const { a, local, seed } = await memoryPair()
  toolNames = ['memory']
  toolArgs = () => ({ operation: 'upsert', book: local, key: seed.key, content: '断点前的更新' })
  responsePlan = ['tool', 'failure']
  const first = await edit(a, { type: 'send', text: '更新约定' })
  if (first.kind !== 'run') throw new Error('未启动运行')
  const call = await waiting(a)
  await command({ type: 'tool.approve', sessionId: a, runId: first.id, callId: call.callId, approvalId: call.approval!.id, decision: 'once' })
  const failed = await finish(a, first.id)
  expect(failed.generation.resume).toMatchObject({ runId: first.id, issue: null })
  responsePlan = ['answer']
  const next = await edit(a, { type: 'resume', runId: first.id })
  if (next.kind !== 'run') throw new Error('未启动续跑')
  const done = await finish(a, next.id)
  expect(done.toolCalls).toEqual(failed.toolCalls)
  const entries = async () => (await load(a)).memoryBooks.find(book => book.instanceId === local)!.entries
  await page.reload(); await openSession(page, '工具验收会话')
  const reply = page.locator(`[data-message-id="${done.session!.messages.at(-1)!.id}"]`)
  await reply.hover()
  await reply.getByRole('button', { name: '消息操作', exact: true }).click()
  await reply.getByRole('button', { name: '删除消息', exact: true }).click()
  const dialog = page.getByRole('alertdialog', { name: '删除消息？' })
  await expect(dialog).toContainText('记忆条目也将一并回滚')
  expect(await entries()).toMatchObject([{ content: '断点前的更新' }])
  await dialog.getByRole('button', { name: '删除消息', exact: true }).click()
  await expect.poll(entries).toEqual([seed])
})
