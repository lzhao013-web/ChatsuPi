import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, ChatState } from '@chatsupi/core/chat-contracts'
import type { GlobalModelProfile } from '@chatsupi/core/configuration'
import { configureModel, configureRpOpening, createDefaultPersona } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openSession } from './fixtures/session-navigation'

let profile: string, app: ElectronApplication, page: Page, endpoint: string, responseDelay: number, replyText: string
let server: ReturnType<typeof createServer>, requests: { model: string; messages: { role: string; content: string }[]; max_tokens: number; temperature?: number; tools?: { function: { name: string } }[] }[]
const load = (id: string | null = null) => inspectChat(page, id)
const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
async function launch() {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
  page = await app.firstWindow(); await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
async function create(presetId = 'rp') {
  const entity = await command({ type: 'entity.create', name: '分层实体', presetId }); if (entity.kind !== 'entity') throw new Error('没有实体')
  const session = await command({ type: 'session.create', entityId: entity.id, title: '分层会话' }); if (session.kind !== 'session') throw new Error('没有会话')
  return { entityId: entity.id, id: session.id }
}
async function generate(id: string) {
  const session = (await load(id)).session!
  const run = await command({ type: 'generate', sessionId: id, version: session.version }); if (run.kind !== 'run') throw new Error('没有运行')
  await expect.poll(async () => (await load(id)).runs.find((item) => item.id === run.id)?.status).toBe('succeeded')
  return (await load(id)).runs[0]
}
function database(action: string, config?: unknown) {
  const result = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/configuration-database.mjs'), profile, action], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, input: config === undefined ? undefined : JSON.stringify(config), windowsHide: true, encoding: 'utf8', timeout: 30_000 })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout
}
async function inspect(): Promise<{ tables: string[]; rows: { settings_json: string }[]; pending: number }> { return JSON.parse(database('inspect')) }
async function editModel(model: GlobalModelProfile) {
  const connection = (await load()).global.connections.find((item) => item.id === model.connectionId)!
  await page.getByRole('complementary', { name: '连接列表', exact: true }).getByRole('button').filter({ hasText: connection.name }).click()
  const profile = page.getByRole('region', { name: `模型配置 ${model.name}`, exact: true })
  await profile.getByRole('button', { expanded: false }).click()
  await profile.getByText('生成参数', { exact: true }).click()
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-scope-')); requests = []; responseDelay = 0; replyText = '分层回复'
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    if (responseDelay) await new Promise<void>((done) => {
      const timer = setTimeout(done, responseDelay)
      response.once('close', () => { clearTimeout(timer); done() })
    })
    if (response.destroyed) return
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`data: ${JSON.stringify({ id: 'scope', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done)); const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  endpoint = `http://127.0.0.1:${address.port}/v1`
  const version = test.info().title.match(/^v([56]) /)?.[1]
  if (version) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const seeded = spawnSync(createRequire(import.meta.url)('electron'), [resolve('tests/fixtures/create-v2.mjs'), profile, endpoint, `--v${version}`], { env, windowsHide: true, encoding: 'utf8', timeout: 30_000 })
    expect(seeded.status, seeded.stderr).toBe(0)
  }
  await launch()
  if (!version) await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: endpoint, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
})
test.afterEach(async () => { await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

test('配置文件、会话数据、凭据和 Electron 状态分目录，数据库没有重复全局配置', async () => {
  const { id, entityId } = await create()
  const state = await load(id), raw = await inspect()
  expect(raw.tables).toContain('entity_refs'); expect(raw.tables).not.toContain('entities'); expect(raw.tables).not.toContain('app_settings'); expect(raw.tables).not.toContain('credentials'); expect(raw.tables).not.toContain('probe_config')
  expect(JSON.parse(raw.rows[0].settings_json)).toEqual(state.session!.settings); expect(raw.pending).toBe(0)
  const global = JSON.parse(await readFile(join(profile, 'config', 'global', 'config.json'), 'utf8'))
  const entity = JSON.parse(await readFile(join(profile, 'config', 'entities', `${entityId}.json`), 'utf8'))
  expect(global).toEqual(state.global); expect(entity.instances.find((item: { moduleId: string }) => item.moduleId === 'user-persona').config).toEqual({ relationship: '' })
  expect(await readdir(join(profile, 'data', 'credentials'))).toContain('vault.sqlite')
  expect(await app.evaluate(({ app }) => app.getPath('sessionData'))).toBe(join(profile, 'state', 'electron'))
})
test('旧思考设置从会话数据库读取，当前命令只接受按模型保存的覆盖', async () => {
  const { id } = await create()
  const before = (await load(id)).session!
  const { modelProfileId } = before.settings
  await app.close()
  const db = new DatabaseSync(join(profile, 'data', 'conversations.sqlite'))
  try {
    db.prepare("UPDATE sessions SET settings_json = json_set(settings_json, '$.thinkingLevel', 'auto') WHERE id = ?").run(id)
  } finally { db.close() }
  await launch()
  const current = (await load(id)).session!
  expect(current.settings.thinkingLevels).toEqual({ [modelProfileId]: 'auto' })
  expect(current.settings).not.toHaveProperty('thinkingLevel')
  const target = { type: 'session.settings' as const, sessionId: id, version: current.version }
  const legacy = { ...current.settings, thinkingLevel: 'off' }
  await expect(command({ ...target, settings: legacy })).rejects.toThrow('thinkingLevel')
  await command({ ...target, settings: current.settings })
  expect(JSON.parse((await inspect()).rows[0].settings_json)).toEqual(current.settings)
})

test('实体配置损坏只阻止打开所属会话，修复后恢复原消息与历史请求', async () => {
  const broken = await create()
  await generate(broken.id)
  const before = await load(broken.id)
  const healthy = await command({ type: 'entity.start', name: '健康实体', preset: null, modelProfileId: before.global.defaultModelProfileId, userPersonaId: null })
  if (healthy.kind !== 'session') throw new Error('没有创建测试会话')
  const file = join(profile, 'config', 'entities', `${broken.entityId}.json`)
  await app.close()
  const original = await readFile(file, 'utf8')
  const raw = JSON.parse(original)
  raw.instances[0] = { moduleId: raw.instances[0].moduleId, config: raw.instances[0].config }
  const damaged = JSON.stringify(raw)
  await writeFile(file, damaged)
  await launch()
  const blocked = await load(broken.id)
  expect(blocked.session).toBeNull()
  expect(blocked.unavailableSessionEntityId).toBe(broken.entityId)
  expect(blocked.unavailableEntities).toEqual([expect.objectContaining({ id: broken.entityId, name: '分层实体', issue: expect.stringContaining('instances.0.instanceId') })])
  expect(blocked.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: broken.id, entityId: broken.entityId })]))
  await expect(command({ type: 'session.create', entityId: broken.entityId })).rejects.toThrow('配置异常')
  const nav = page.getByRole('navigation', { name: '实体和会话' })
  const badRow = nav.getByRole('button', { name: /分层实体.*配置异常/ })
  await badRow.focus(); await badRow.press('Enter')
  const detail = page.getByRole('region', { name: '实体配置异常' })
  await expect(detail.getByText(`entities/${broken.entityId}.json`)).toBeVisible()
  await expect(detail.getByText(/instances\.0\.instanceId/)).toBeVisible()
  await expect(page.getByLabel('输入消息')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('unavailable-entity.png'))
  await openSession(page, (await load(healthy.id)).session!.title)
  await page.getByLabel('输入消息').fill('继续当前对话')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByTestId('chat-message').filter({ hasText: '分层回复' })).toBeVisible()
  expect((await page.evaluate(() => window.chatsupiChat.storageUsage())).groups.find((g) => g.id === 'sessions')?.items).toContainEqual(expect.objectContaining({ label: '分层实体 · 分层会话' }))
  expect(await readFile(file, 'utf8')).toBe(damaged)
  await app.close()
  await writeFile(file, original)
  await launch()
  const recovered = await load(broken.id)
  expect(recovered.unavailableEntities).toEqual([])
  expect(recovered.session).toEqual(before.session)
  expect(recovered.runs).toEqual(before.runs)
  await openSession(page, '分层会话')
  await expect(page.getByTestId('chat-message').filter({ hasText: '分层回复' })).toBeVisible()
})
test('旧语音服务和未启用的配置分别迁入预设，重启保留默认选择、音色和凭据', async () => {
  const url = 'https://speech.example.test/team-a/v1', file = join(profile, 'config', 'global', 'config.json')
  const voice = { id: randomUUID(), name: '广播', note: '', reference: null, transcript: '', remote: { provider: 'compatible', baseUrl: url, voiceId: 'host' } }
  await page.evaluate(url => window.chatsupiSpeech.saveKey('compatible', 'test-only-voice-key', url), url)
  const { global } = await load()
  await app.close()
  await writeFile(file, JSON.stringify({ ...global, voiceLibrary: [voice], speechService: {
    baseUrl: 'http://localhost:8877', model: 'drama-3', active: 'compatible', compatible: { baseUrl: url, model: 'tts-a' },
    minimax: { model: 'speech-2.8-hd', speed: 1.3, emotion: 'happy' },
  } }))
  await launch()
  const migrated = (await load()).global
  expect(migrated.speechPresets).toHaveLength(3)
  expect(migrated.speechPresets).toEqual(expect.arrayContaining([
    expect.objectContaining({ provider: 'compatible', baseUrl: url, model: 'tts-a', id: migrated.defaultSpeechPresetId }),
    expect.objectContaining({ provider: 'local', model: 'drama-3', baseUrl: 'http://localhost:8877' }),
    expect.objectContaining({ provider: 'minimax', model: 'speech-2.8-hd', speed: 1.3, emotion: 'happy' }),
  ]))
  expect(migrated.voiceLibrary).toEqual([voice])
  expect(await page.evaluate(url => window.chatsupiSpeech.hasKey('compatible', url), url)).toBe(true)
  expect(await readFile(file, 'utf8')).not.toMatch(/speechService|test-only-voice-key/)
  await app.close(); await launch()
  expect((await load()).global).toEqual(migrated)
})

test('配置缺失或不是 JSON 时仍可启动，恢复后继续迁移并保留参考音频', async () => {
  const missing = await create(), malformed = await create()
  const directory = join(profile, 'config', 'entities')
  const missingFile = join(directory, `${missing.entityId}.json`), malformedFile = join(directory, `${malformed.entityId}.json`)
  await app.close()
  const original = await readFile(malformedFile, 'utf8')
  const entity = JSON.parse(await readFile(missingFile, 'utf8')) as ChatState['entities'][number]
  const reference = { id: randomUUID(), name: '旧参考音频' }, instanceId = randomUUID()
  entity.instances.push({ instanceId, moduleId: 'character-speech', name: '旧音色', enabled: false, configVersion: 1, config: { reference, transcript: '参考台词' } })
  await rm(missingFile); await writeFile(malformedFile, '{')
  const filename = join(profile, 'data', 'conversations.sqlite')
  const db = new DatabaseSync(filename)
  const migrations = "('voice-library-v1', 'tool-preferences')"
  try {
    db.exec(`DELETE FROM configuration_initializations WHERE name IN ${migrations}`)
    db.prepare("UPDATE sessions SET context_json=json_set(context_json, '$.disabledTools', json(?)) WHERE id=?").run('["unknown-legacy-key"]', missing.id)
    db.prepare('INSERT INTO speech_references(id, wav) VALUES (?, ?)').run(reference.id, Buffer.from('saved-audio'))
  } finally { db.close() }
  await launch()
  const blocked = await load()
  expect(blocked.entities.map(item => item.id)).toEqual([blocked.guideEntityId])
  expect(blocked.unavailableEntities.map((item) => item.issue)).toEqual(['找不到实体配置文件。', '配置文件不是有效的 JSON。'])
  await expect(page.getByRole('button', { name: /配置异常/ })).toHaveCount(2)
  await expect(page.getByText('从预设创建后，指令与资料都可以继续增删和独立配置。')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '你的对话，由你组合' })).toBeVisible()
  await app.close()
  const pending = new DatabaseSync(filename, { readOnly: true })
  try {
    expect(pending.prepare(`SELECT name FROM configuration_initializations WHERE name IN ${migrations}`).all()).toEqual([])
    expect(pending.prepare('SELECT id FROM speech_references WHERE id=?').get(reference.id)).toEqual({ id: reference.id })
  } finally { pending.close() }
  expect(await readFile(malformedFile, 'utf8')).toBe('{')
  await writeFile(missingFile, JSON.stringify(entity)); await writeFile(malformedFile, original)
  await launch()
  const recovered = await load(missing.id)
  const voice = recovered.global.voiceLibrary?.find((v) => v.reference?.id === reference.id)
  expect(voice?.transcript).toBe('参考台词')
  expect(recovered.entities.find((item) => item.id === missing.entityId)?.instances.find((item) => item.instanceId === instanceId)?.config).toMatchObject({ voiceId: voice!.id })
  expect(recovered.session?.context.disabledTools).toContain('unknown-legacy-key')
  const completed = new DatabaseSync(filename, { readOnly: true })
  try {
    expect(completed.prepare(`SELECT name FROM configuration_initializations WHERE name IN ${migrations}`).all()).toHaveLength(2)
    expect(completed.prepare('SELECT id FROM speech_references WHERE id=?').get(reference.id)).toEqual({ id: reference.id })
  } finally { completed.close() }
})
test('同一实体的会话选择不同模型与人设，修改全局资源不重写旧开场白和快照', async () => {
  await createDefaultPersona(page)
  await configureRpOpening(page)
  const { id: a, entityId } = await create()
  const config = (await load()).global, personaId = randomUUID(), modelId = randomUUID()
  config.personas.push({ id: personaId, name: '另一用户', description: '独立身份' })
  config.models.push({ ...config.models.find((item) => item.id === config.defaultModelProfileId)!, id: modelId, name: '另一生成配置', maxTokens: 128, temperature: 0.4 })
  await command({ type: 'global.save', config })
  const made = await command({ type: 'session.create', entityId, title: '会话 B' }); if (made.kind !== 'session') throw new Error('没有会话')
  let b = (await load(made.id)).session!
  await command({ type: 'session.settings', sessionId: b.id, version: b.version, settings: { ...b.settings, modelProfileId: modelId, userPersonaId: personaId } })
  const oldOpening = b.messages[0], oldRun = await generate(a)
  await generate(b.id)
  expect(requests[0].max_tokens).toBe(256); expect(requests[1].max_tokens).toBe(128); expect(requests[1].temperature).toBe(0.4)
  expect(requests[1].messages[0].content).toContain('另一用户'); expect(requests[0].messages[0].content).toContain('测试用户')
  const updated = (await load()).global; updated.personas.find((item) => item.id === personaId)!.name = '更新的全局称呼'; await command({ type: 'global.save', config: updated })
  await generate(b.id); expect(requests[2].messages[0].content).toContain('更新的全局称呼')
  b = (await load(b.id)).session!; expect(b.messages[0]).toEqual(oldOpening); expect((await load(a)).runs[0]).toEqual(oldRun)
  await app.close(); await launch(); expect((await load(b.id)).session!.settings.userPersonaId).toBe(personaId)
})
test('失效引用、删除已引用资源、并发版本和会话自定义模型被拒绝', async () => {
  await createDefaultPersona(page)
  const { id } = await create(), state = await load(id), session = state.session!
  const config = structuredClone(state.global); config.personas = config.personas.filter((item) => item.id !== session.settings.userPersonaId); config.defaultUserPersonaId = null
  await expect(command({ type: 'global.save', config })).rejects.toThrow('人设')
  await expect(command({ type: 'session.settings', sessionId: id, version: session.version, settings: { ...session.settings, modelProfileId: randomUUID() } })).rejects.toThrow('模型')
  await command({ type: 'global.save', config: state.global })
  await expect(command({ type: 'global.save', config: state.global })).rejects.toThrow('已更新')
  const rejected = await page.evaluate(async (id) => { try { await window.chatsupiChat.command({ type: 'model.save', sessionId: id, version: 1, settings: {} } as unknown as ChatCommand); return false } catch { return true } }, id)
  expect(rejected).toBe(true); expect((await load(id)).session!.settings).toEqual(session.settings)
})
test('删除被使用的模型需要确认替代配置，批量切换且保留历史请求', async () => {
  const { id, entityId } = await create()
  const config = (await load()).global
  const original = config.models.find((model) => model.id === config.defaultModelProfileId)!
  const replacement = { ...original, id: randomUUID(), name: '替代配置', modelId: 'replacement-model', maxTokens: 512 }
  const other = await command({ type: 'session.create', entityId, title: '同样使用旧模型' })
  if (other.kind !== 'session') throw new Error('没有第二个会话')
  const oldRun = await generate(id)
  await command({ type: 'global.save', config: { ...config, models: [...config.models, replacement], defaultModelProfileId: replacement.id } })
  const unaffected = await command({ type: 'session.create', entityId, title: '已使用替代配置' })
  if (unaffected.kind !== 'session') throw new Error('没有第三个会话')
  const unchanged = (await load(unaffected.id)).session!
  const current = (await load()).global
  const removal = { ...current, models: current.models.filter((model) => model.id !== original.id) }
  await expect(command({ type: 'global.save', config: removal })).rejects.toThrow('请选择替代模型')
  for (const sessionIds of [[id], [id, id]]) {
    await expect(command({ type: 'global.save', config: removal, modelReassignment: { modelProfileId: replacement.id, sessionIds } })).rejects.toThrow('重新确认删除')
  }
  expect((await load()).global).toEqual(current)

  await page.reload(); await openSession(page, '分层会话')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: /测试连接/ }).click()
  await settings.getByRole('region', { name: `模型配置 ${original.name}`, exact: true }).getByRole('button', { expanded: false }).click()
  await settings.getByRole('region', { name: `模型配置 ${original.name}`, exact: true }).getByRole('button', { name: '删除模型配置' }).click()
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '为受影响的会话选择替代模型' })
  await expect(dialog.getByRole('list', { name: '受影响的会话' }).getByRole('listitem')).toHaveText(['分层实体 · 分层会话', '分层实体 · 同样使用旧模型'])
  await expect(dialog.getByRole('button', { name: '切换会话并保存' })).toBeDisabled()
  await dialog.getByLabel('替代模型').selectOption(replacement.id)
  await captureWindow(app, test.info().outputPath('replace-deleted-model.png'))
  await dialog.getByRole('button', { name: '切换会话并保存' }).click()
  await expect(settings).toHaveCount(0)
  expect((await load()).global.models.some((model) => model.id === original.id)).toBe(false)
  expect((await load(id)).session!.settings.modelProfileId).toBe(replacement.id)
  expect((await load(other.id)).session!.settings.modelProfileId).toBe(replacement.id)
  expect((await load(unaffected.id)).session).toEqual(unchanged)
  expect((await load(id)).runs[0]).toEqual(oldRun)
  await app.close(); await launch()
  await generate(id)
  expect(requests.at(-1)).toMatchObject({ model: 'replacement-model', max_tokens: 512 })
})

test('不可用的模块不会阻止打开已有会话，停用后仍保留原配置和历史', async () => {
  const { id, entityId } = await create()
  const oldRun = await generate(id)
  const before = await load(id), entity = before.entities.find((item) => item.id === entityId)!
  const instance = entity.instances.find((item) => item.moduleId === 'context-text' && item.name === '对话背景')!
  await app.close()
  instance.moduleId = 'unavailable-reference'
  entity.revision++
  await writeFile(join(profile, 'config', 'entities', `${entityId}.json`), JSON.stringify(entity))
  await launch(); await openSession(page, '分层会话')
  const broken = await load(id)
  expect(broken.session?.messages).toEqual(before.session?.messages)
  expect(broken.runs[0]).toEqual(oldRun)
  expect(broken.preview).toMatchObject({ ok: false, error: expect.stringContaining('模块不可用') })
  await expect(command({ type: 'generate', sessionId: id, version: broken.session!.version })).rejects.toThrow('模块不可用')
  expect(requests).toHaveLength(1)
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  const modules = page.getByRole('region', { name: '模块参与' })
  await expect(modules.getByText(/模块不可用/)).toBeVisible()
  await expect(modules.getByRole('button', { name: '修复模块配置' })).toBeVisible()
  await modules.locator('summary').first().click()
  await modules.getByLabel(`${instance.name}的会话参与状态`).selectOption('disabled')
  await expect.poll(async () => (await load(id)).preview?.ok).toBe(true)
  await generate(id)
  const recovered = await load(id)
  expect(recovered.entities.find((item) => item.id === entityId)?.instances.find((item) => item.instanceId === instance.instanceId)).toEqual(instance)
  expect(recovered.runs.find((run) => run.id === oldRun.id)).toEqual(oldRun)
})

test('命令校验展示字段与中文原因，不暴露输入值或 Electron 包装', async () => {
  const before = await load(), secret = 'synthetic-private-key-'.repeat(200)
  const cases = [
    { input: { type: 'send', sessionId: 'bad-session', version: 0, text: ' ' }, details: ['sessionId：无效UUID', 'version：', '命令：发送内容不能为空'] },
    { input: { type: 'connection.key', key: secret }, details: ['connectionId：', 'key：', '4096'] },
    { input: { type: 'preset.save', id: null, revision: 0, content: { name: '非法', description: '', modules: [], workspaceDirectory: '/private-input-value' } }, details: ['content：', 'workspaceDirectory'] },
    { input: { type: 'global.save', config: { ...before.global, defaultModelProfileId: randomUUID() } }, details: ['config：默认模型配置不存在'] },
    { input: { type: 'unknown-command' }, details: ['type：'] },
    { input: null, details: ['命令：'] },
  ]
  for (const { input, details } of cases) {
    const message = await page.evaluate(async (input) => {
      try { await window.chatsupiChat.command(input as ChatCommand); return '未拒绝非法命令' }
      catch (error) { return error instanceof Error ? error.message : String(error) }
    }, input)
    expect(message).toMatch(/^命令参数不合法：/)
    for (const detail of details) expect(message).toContain(detail)
    expect(message).not.toContain('Error invoking remote method')
    expect(message).not.toContain('synthetic-private-key')
    expect(message).not.toContain('/private-input-value')
    expect(message).not.toContain('bad-session')
  }
  expect((await load()).global).toEqual(before.global)
  expect((await load()).presets).toEqual(before.presets)
})

test('全局设置显示错误字段和提供者范围，修正后可正常保存', async () => {
  const config = (await load()).global
  config.models[0].capabilities = { temperatureMax: 1 }
  await command({ type: 'global.save', config })
  await page.reload()
  const before = (await load()).global, model = before.models[0]
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await editModel(model)
  await page.getByLabel('供应商模型 ID', { exact: true }).first().fill('')
  await page.getByLabel('最大输出 Token', { exact: true }).first().fill('0')
  await page.getByLabel('Temperature（留空使用供应商默认）', { exact: true }).first().fill('2')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const alert = page.getByRole('dialog').getByRole('alert')
  await expect(alert).toContainText('config.models[0].modelId：')
  await expect(alert).toContainText('config.models[0].maxTokens：')
  await expect(alert).not.toContainText('Error invoking remote method')
  expect((await load()).global).toEqual(before)
  await expect(page.getByLabel('最大输出 Token', { exact: true }).first()).toHaveValue('0')
  await alert.scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('command-validation-error.png'))
  await page.getByLabel('供应商模型 ID', { exact: true }).first().fill(model.modelId)
  await page.getByLabel('最大输出 Token', { exact: true }).first().fill(String(model.maxTokens))
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(alert).toContainText('Temperature 超出支持范围')
  await page.getByLabel('Temperature（留空使用供应商默认）', { exact: true }).first().fill('0.5')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load()).global).toEqual({ ...before, models: [{ ...model, temperature: 0.5 }], revision: before.revision + 1 })
})

test('大输出和兼容温度原样发送，可选能力通过界面配置并持久化', async () => {
  const { id } = await create('assistant'), config = (await load()).global
  const index = config.models.findIndex((model) => model.id === config.defaultModelProfileId)
  config.models[index].maxTokens = 65536; config.models[index].temperature = 1.5
  await command({ type: 'global.save', config })
  await generate(id)
  expect(requests[0].max_tokens).toBe(65536); expect(requests[0].temperature).toBe(1.5)
  await page.reload()
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await editModel(config.models[index])
  await expect(page.getByLabel('最大输出 Token', { exact: true }).first()).toHaveValue('65536')
  await page.getByText('模型能力与思考', { exact: true }).click()
  await page.getByText('模型能力（可选）', { exact: true }).first().click()
  await page.getByLabel('上下文窗口 Token', { exact: true }).first().fill('262144')
  await page.getByLabel('模型输出能力上限 Token', { exact: true }).first().fill('65536')
  await page.getByLabel('Temperature 能力下限', { exact: true }).first().fill('0')
  await page.getByLabel('Temperature 能力上限', { exact: true }).first().fill('2')
  await page.getByLabel('最大输出 Token', { exact: true }).first().fill('65537')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('最大输出为 65536 Token')
  await page.getByLabel('最大输出 Token', { exact: true }).first().fill('65536')
  await page.getByLabel('上下文窗口 Token', { exact: true }).first().scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('model-capabilities.png'))
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const capabilities = { contextWindow: 262144, maxOutputTokens: 65536, temperatureMin: 0, temperatureMax: 2 }
  expect((await load(id)).sessionModel?.capabilities).toEqual(capabilities)
  await app.close(); await launch()
  expect((await load(id)).sessionModel?.capabilities).toEqual(capabilities)
  await generate(id); expect(requests[1].max_tokens).toBe(65536)
})

test('现有模型 ID 自动带入 Pi 上下文窗口，手动覆盖与清空生效且不改写中转请求', async () => {
  const { id } = await create('assistant')
  const initial = (await load()).global, index = initial.models.findIndex((model) => model.id === initial.defaultModelProfileId)
  await page.reload(); await openSession(page, '分层会话')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await editModel(initial.models[index])
  await page.getByLabel('供应商模型 ID', { exact: true }).first().fill('gpt-4o')
  await page.getByLabel('最大输出 Token', { exact: true }).first().fill('200000')
  await page.getByLabel('Temperature（留空使用供应商默认）', { exact: true }).first().fill('1.5')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const context = page.getByTestId('context-usage')
  await expect(context).toContainText('128,000 Token')
  const expectWindowSource = async (source: string) => {
    if (!await context.getByRole('region', { name: '上下文用量详情', exact: true }).isVisible()) await context.locator('.context-usage-trigger').click()
    await context.getByRole('button', { name: '查看上下文预览', exact: true }).click()
    const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
    await preview.getByText('查看模型输入', { exact: true }).click()
    await expect(preview.getByText(/^窗口来源：/)).toContainText(source)
    await preview.getByRole('button', { name: '关闭', exact: true }).click()
  }
  await expectWindowSource('Pi 模型目录参考')
  expect((await load(id)).sessionModel?.capabilities).toBeUndefined()
  await generate(id)
  expect(requests[0]).toMatchObject({ model: 'gpt-4o', max_tokens: 200000, temperature: 1.5 })
  for (const [window, expected, source] of [['262144', '262,144 Token', '手动配置'], ['', '128,000 Token', 'Pi 模型目录参考']] as const) {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await editModel(initial.models[index])
    await page.getByText('模型能力与思考', { exact: true }).click()
    await page.getByText('模型能力（可选）', { exact: true }).first().click()
    await page.getByLabel('上下文窗口 Token', { exact: true }).first().fill(window)
    await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(context).toContainText(expected)
    await expectWindowSource(source)
  }
  const saved = (await load(id)).global
  expect(saved.models[index].capabilities).toBeUndefined()
  await captureWindow(app, test.info().outputPath('pi-model-automatic-window.png'))
  await app.close(); await launch(); await openSession(page, '分层会话')
  await expect(page.getByTestId('context-usage')).toContainText('128,000 Token')
  expect((await load(id)).global).toEqual(saved)
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  await editModel(saved.models[index])
  await page.getByLabel('供应商模型 ID', { exact: true }).first().fill('private-model-alias')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
  await expect(page.getByTestId('context-usage')).toContainText('窗口未知')
})

test('上下文用量固定在输入框下方，宽窄窗口均可从卡片打开预览且不挤动输入操作', async () => {
  const config = (await load()).global
  config.models.find((model) => model.id === config.defaultModelProfileId)!.capabilities = { contextWindow: 262144 }
  await command({ type: 'global.save', config })
  const { id } = await create('assistant'), session = (await load(id)).session!
  await command({ type: 'custom.create', sessionId: id, version: session.version, name: '项目资料', text: '连接协议、模型窗口和上下文估算相互独立，修改时保留现有配置与历史记录。\n'.repeat(5000), enabled: true, mode: { kind: 'system' } })
  await page.reload(); await openSession(page, '分层会话')
  const input = page.getByLabel('输入消息'), context = page.locator('.composer').getByTestId('context-usage'), summary = context.locator('.context-usage-trigger')
  await expect(context).toContainText('262,144 Token')
  await expect(page.getByText('按已保存上下文生成 · 未发送文字仅由“发送”提交', { exact: true })).toHaveCount(0)
  await expect(summary.locator('.context-meter')).toHaveCount(1)
  await expect(summary).toHaveText(/^\d+%$/)
  await expect(summary).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(summary).toHaveAttribute('title', /上下文：已保存输入约 [\d,]+ \/ 262,144 Token，估算占用/)
  await expect(context).not.toContainText('已保存输入的估算，含工具定义')
  await expect(summary).toHaveAccessibleName(/上下文：已保存输入约 [\d,]+ \/ 262,144 Token/)
  for (const [width, height] of [[1280, 840], [480, 640]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.width, size.height), { width, height })
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
    const inputBox = (await input.boundingBox())!, summaryBox = (await summary.boundingBox())!
    expect(summaryBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height)
    await expect(page.getByRole('button', { name: '生成回复', exact: true })).toBeInViewport()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath(`context-composer-${width}.png`))
    await summary.click()
    const details = page.getByRole('region', { name: '上下文用量详情', exact: true })
    await expect(details).toBeVisible()
    await expect(details.getByText('本会话累计')).toBeVisible()
    const compress = details.getByRole('button', { name: '上下文压缩', exact: true })
    await expect(compress).toBeVisible()
    await expect(details.getByRole('button', { name: '查看上下文预览', exact: true })).toBeVisible()
    await expect(page.locator('.composer').getByRole('button', { name: '上下文预览', exact: true })).toHaveCount(0)
    const detailsBox = (await details.boundingBox())!, afterInputBox = (await input.boundingBox())!
    expect(detailsBox.y).toBeGreaterThanOrEqual(0)
    expect(detailsBox.x).toBeGreaterThanOrEqual(0)
    expect(detailsBox.x + detailsBox.width).toBeLessThanOrEqual(width)
    expect(detailsBox.y + detailsBox.height).toBeLessThanOrEqual(summaryBox.y)
    expect(afterInputBox).toEqual(inputBox)
    await captureWindow(app, test.info().outputPath(`context-details-${width}.png`))
    await compress.press('Enter')
    const compression = page.getByRole('dialog', { name: '上下文压缩', exact: true })
    await expect(compression.getByText(/^高级设置/)).toBeVisible()
    await expect(compression.getByRole('button', { name: '压缩', exact: true })).toBeDisabled()
    await expect(compression.getByRole('button', { name: '清理', exact: true })).toBeDisabled()
    expect(await compression.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await captureWindow(app, test.info().outputPath(`compression-${width}.png`))
    await page.keyboard.press('Escape')
    await expect(compress).toBeFocused()
    const savedEstimate = await details.locator('.context-usage-values').textContent()
    await input.fill('待发送的草稿')
    await expect(details.locator('.context-usage-values')).toHaveText(savedEstimate!)
    const previewButton = details.getByRole('button', { name: '查看上下文预览 含草稿', exact: true })
    await previewButton.press('Enter')
    const preview = page.getByRole('dialog', { name: '上下文预览', exact: true })
    await expect(preview.getByText('含待发送消息', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(previewButton).toBeFocused()
    await previewButton.press('Enter')
    await expect(preview).toBeVisible()
    await page.mouse.click(4, 4)
    await expect(preview).toBeHidden()
    await expect(previewButton).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(details).toBeHidden()
    await expect(summary).toBeFocused()
    await summary.click()
    await expect(details).toBeVisible()
    await page.mouse.click(4, 4)
    await expect(details).toBeHidden()
    await summary.click()
    const more = page.getByRole('button', { name: '更多会话操作', exact: true })
    await more.press('Enter')
    await expect(page.getByRole('button', { name: '历史请求', exact: true })).toBeVisible()
    await expect(details).toBeHidden()
    await page.keyboard.press('Escape')
    await summary.click()
    await page.getByRole('button', { name: '会话设置', exact: true }).press('Enter')
    await page.getByRole('dialog', { name: '会话设置', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
    await expect(details).toBeHidden()
    await input.clear()
  }
})

test('切换会话后只保留一个关闭的上下文用量入口', async () => {
  const { entityId } = await create('assistant')
  await command({ type: 'session.create', entityId, title: '第二会话' })
  await page.reload()
  const context = page.getByTestId('context-usage')
  const details = context.getByRole('region', { name: '上下文用量详情', exact: true })
  for (const title of ['分层会话', '第二会话', '分层会话']) {
    const link = page.getByRole('button', { name: title, exact: true })
    await openSession(page, title)
    await expect(link).toHaveAttribute('aria-current', 'page')
    await expect(context).toHaveCount(1)
    await expect(details).toBeHidden()
    await context.locator('.context-usage-trigger').click()
    await expect(details).toBeVisible()
  }
})

test('压缩预览不提交草稿，编辑应用后可恢复原文', async () => {
  const { id } = await create('assistant')
  const original = '早期商定的会议地点是灯塔。'.repeat(50)
  for (const text of [original, '重要约定', '最近的原文']) {
    await command({ type: 'message.insert', sessionId: id, version: (await load(id)).session!.version, role: 'user', text })
  }
  const config = (await load()).global
  config.models.find(m => m.id === config.defaultModelProfileId)!.capabilities = { contextWindow: 2048 }
  await command({ type: 'global.save', config })
  await page.reload(); await openSession(page, '分层会话')
  const draft = page.getByRole('textbox', { name: '输入消息', exact: true })
  await draft.fill('尚未发送'.repeat(1500))
  await expect(page.getByRole('button', { name: '预览与整理' })).toBeVisible()
  await draft.fill('尚未发送')
  await expect(page.getByRole('button', { name: '预览与整理' })).toBeHidden()
  const messages = page.getByTestId('chat-message')
  await messages.nth(1).getByRole('button', { name: '消息操作', exact: true }).press('Enter')
  await page.getByRole('button', { name: '保护此消息' }).click()
  await expect.poll(async () => (await load(id)).session!.context.compression?.protectedIds.length).toBe(1)
  await messages.first().getByRole('button', { name: '消息操作', exact: true }).press('Enter')
  await page.getByRole('button', { name: '压缩到这里' }).click()
  const dialog = page.getByRole('dialog', { name: '上下文压缩', exact: true })
  await dialog.getByText(/^高级设置/).click()
  await dialog.getByLabel('最近保留原文（条）').fill('1')
  await dialog.getByRole('button', { name: '保存设置' }).click()
  await expect(dialog.getByText('已保存当前成员的压缩设置。')).toBeVisible()
  const configured = (await load(id)).session!
  expect(configured.context.compression).toMatchObject({ settings: { mode: 'notify', keep: 1 }, protectedIds: [configured.messages[1].id] })
  await expect(dialog.getByRole('combobox', { name: '压缩范围' })).toHaveValue(configured.messages[0].id)
  expect(requests).toHaveLength(0)
  replyText = '会议地点：灯塔'
  await dialog.getByRole('button', { name: '生成压缩预览' }).click()
  const summary = dialog.getByLabel(/历史摘要 ·/)
  await expect(summary).toHaveValue(replyText)
  expect(JSON.stringify(requests.at(-1))).not.toMatch(/尚未发送|重要约定|最近的原文/)
  await summary.fill('约在灯塔见面')
  await dialog.getByRole('button', { name: '应用压缩' }).click()
  await expect(dialog.getByText('约在灯塔见面')).toBeVisible()
  const compressed = await load(id)
  expect(compressed.session!.messages[0].text).toBe(original)
  expect(compressed.preview?.ok && JSON.stringify(compressed.preview.value.messages)).toContain('约在灯塔见面')
  await dialog.getByRole('button', { name: '恢复原文' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '恢复原文' }).click()
  await expect(dialog.getByText('已恢复原参与设置。')).toBeVisible()
  await dialog.getByRole('button', { name: '关闭上下文压缩' }).click()
  await expect(draft).toHaveValue('尚未发送')
  await page.locator('.context-usage-trigger').click()
  await page.getByRole('button', { name: '上下文压缩', exact: true }).click()
  const auto = dialog.getByRole('switch', { name: '自动压缩', exact: true })
  await auto.check()
  await expect(auto).toBeChecked()
  await expect(dialog.getByText('已保存当前成员的压缩设置。')).toBeVisible()
  await dialog.getByRole('button', { name: '关闭上下文压缩' }).click()
  const restored = await load(id)
  expect(restored.preview?.ok && JSON.stringify(restored.preview.value.messages)).toContain(original)
  await command({ type: 'compression.configure', sessionId: id, version: restored.session!.version,
    settings: { ...configured.context.compression!.settings, mode: 'auto', trigger: 25, target: 10 }, protectedIds: [configured.messages[1].id] })
  const reply = await generate(id)
  expect(reply.requests).toHaveLength(2)
  expect(JSON.stringify(reply.requests[0])).toContain('早期商定')
  expect(JSON.stringify(reply.requests[1])).toContain('会议地点：灯塔')
  expect(JSON.stringify(reply.requests[1])).not.toContain('早期商定')
})

test('一键压缩立即生效，可从时间线查看摘要，未节省空间时不替换原文', async () => {
  const { id } = await create('assistant')
  const original = '我们会在港口汇合。'.repeat(60)
  for (const text of [original, ...Array.from({ length: 12 }, (_, i) => `最近的对话 ${i}`)]) {
    await command({ type: 'message.insert', sessionId: id, version: (await load(id)).session!.version, role: 'user', text })
  }
  await page.reload(); await openSession(page, '分层会话')
  await page.locator('.context-usage-trigger').click()
  await page.getByRole('button', { name: '上下文压缩', exact: true }).press('Enter')
  const dialog = page.getByRole('dialog', { name: '上下文压缩' })
  const compress = dialog.getByRole('button', { name: '压缩', exact: true })
  replyText = '   '
  await compress.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('历史压缩失败')
  await expect(compress).toBeEnabled()
  replyText = original.repeat(2)
  await compress.click()
  await expect(dialog.getByText(/没有节省空间，尚未应用/)).toBeVisible()
  expect((await load(id)).session!.context.compression).toBeUndefined()
  await dialog.getByRole('button', { name: '取消' }).click()
  replyText = '约在港口汇合'
  responseDelay = 1000
  await compress.press('Enter')
  await expect(dialog.getByRole('button', { name: '停止压缩' })).toBeVisible()
  await expect(dialog.getByRole('status')).toContainText('已压缩 1 条消息')
  await expect(dialog.getByRole('status')).toContainText('节省约')
  await captureWindow(app, test.info().outputPath('summary.png'))
  await dialog.getByRole('button', { name: '撤销' }).press('Enter')
  await expect(dialog.getByText('已撤销。')).toBeVisible()
  expect((await load(id)).session!.context.compression!.archives).toEqual([])
  responseDelay = 0
  await compress.click()
  await expect(dialog.getByText('已压缩 1 条消息')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '查看摘要' }).press('Enter')
  await expect(dialog.getByText(replyText, { exact: true })).toBeInViewport()
  expect((await load(id)).session!.messages[0].text).toBe(original)
})

test('用量线和百分比反映占用，区分达到上限、超出上限和未知窗口', async () => {
  const { id } = await create('assistant'), session = (await load(id)).session!
  await command({ type: 'custom.create', sessionId: id, version: session.version, name: '项目资料', text: '核对接口参数，保留历史记录，并运行相关回归验证。\n'.repeat(500), enabled: true, mode: { kind: 'system' } })
  const tokens = (await load(id)).contextUsage!.estimatedInputTokens!
  const context = page.getByTestId('context-usage'), summary = context.locator('.context-usage-trigger')
  const cases = [
    { capacity: tokens * 400, level: 'normal', readout: '<1%', status: '输入估算' },
    { capacity: tokens * 4, level: 'normal', readout: '25%', status: '输入估算' },
    { capacity: Math.ceil(tokens / .95), level: 'high', readout: '95%', status: '接近上限' },
    { capacity: tokens, level: 'full', readout: '100%', status: '已达上限' },
    { capacity: Math.floor(tokens * .8), level: 'full', readout: '125%', status: '超出上限' },
    { capacity: null, level: 'unknown', readout: '窗口未知', status: '输入估算' },
  ]
  for (const { capacity, level, readout, status } of cases) {
    const config = (await load()).global, model = config.models.find((model) => model.id === config.defaultModelProfileId)!
    model.capabilities = capacity === null ? undefined : { contextWindow: capacity }
    await command({ type: 'global.save', config })
    await page.reload(); await openSession(page, '分层会话')
    await expect(context).toHaveAttribute('data-level', level)
    await expect(summary).toHaveText(capacity === null ? /^≈ [\d,]+ tok$/ : readout)
    await expect(summary).toHaveAccessibleName(new RegExp(readout))
    const line = summary.locator('.context-meter')
    if (capacity === null) await expect(line).toHaveCount(0)
    else {
      await expect(line).toHaveAttribute('data-measured', 'true')
      const fraction = Math.min(tokens / capacity, 1)
      await expect.poll(() => line.locator('i').evaluate((fill) => new DOMMatrixReadOnly(getComputedStyle(fill).transform).a)).toBeCloseTo(fraction, 5)
    }
    if (readout === '25%') {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect(line.locator('i')).toHaveCSS('transition-duration', '0s')
    }
    await captureWindow(app, test.info().outputPath(`context-meter-${level}-${capacity}.png`))
    await summary.press('Enter')
    const details = page.getByRole('region', { name: '上下文用量详情', exact: true })
    await expect(details).toBeVisible()
    if (level === 'full' || level === 'high') await expect(details.locator('.context-usage-heading')).toContainText(status)
    else await expect(details.locator('.context-usage-heading')).toHaveText('已保存输入 / 模型窗口')
    const meter = details.getByRole('meter', { name: '估算上下文占用', exact: true })
    if (capacity === null) await expect(meter).toHaveCount(0)
    else {
      expect(Number(await meter.getAttribute('aria-valuenow'))).toBeCloseTo(Math.min(tokens / capacity * 100, 100))
      await expect(meter).toHaveAttribute('aria-valuetext', (await summary.getAttribute('aria-label'))!)
    }
    await captureWindow(app, test.info().outputPath(`context-meter-details-${level}-${capacity}.png`))
    await summary.press('Escape')
    await expect(details).toBeHidden()
  }
})

test('长模型回复可编辑、排除再纳入，重启后仍进入上下文', async () => {
  const { id } = await create('assistant')
  replyText = '长模型正文'.repeat(16000)
  await generate(id)
  let state = await load(id)
  const message = state.session!.messages.at(-1)!
  expect(message.text).toBe(replyText)
  await command({ type: 'message.save', sessionId: id, version: state.session!.version, messageId: message.id, text: replyText + '编辑', role: 'assistant', enabled: false })
  state = await load(id)
  expect(state.session!.messages.at(-1)!.text).toBe(replyText + '编辑')
  expect(state.preview).toMatchObject({ ok: true })
  expect(state.preview?.ok && state.preview.value.messages.some(({ content }) => content === replyText + '编辑')).toBe(false)
  await command({ type: 'message.save', sessionId: id, version: state.session!.version, messageId: message.id, text: replyText + '编辑', role: 'assistant', enabled: true })
  await app.close(); await launch()
  state = await load(id)
  expect(state.session!.messages.at(-1)!.text).toBe(replyText + '编辑')
  expect(state.preview?.ok && state.preview.value.messages.at(-1)!.content).toBe(replyText + '编辑')
})

test('文件目录只属当前会话，目录变更不影响 Web 工具身份，相对目录拒绝', async () => {
  const { id, entityId } = await create('assistant'), state = await load(id), entity = state.entities.find((item) => item.id === entityId)!
  entity.instances.push({ instanceId: randomUUID(), moduleId: 'file-tools', name: '文件', configVersion: 2, enabled: true, config: { read: true, list: true, search: true } }, { instanceId: randomUUID(), moduleId: 'web-tools', name: 'Web', configVersion: 1, enabled: true, config: { provider: 'tavily', search: false, fetch: true } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  for (const instance of entity.instances.slice(-2)) { const session = (await load(id)).session!; await command({ type: 'module.include', sessionId: id, version: session.version, instanceId: instance.instanceId }) }
  let current = await load(id); expect(current.tools.find((tool) => tool.name === 'read_file')!.issue).toContain('会话设置')
  const webKey = current.tools.find((tool) => tool.name === 'web_fetch')!.key
  await expect(command({ type: 'session.settings', sessionId: id, version: current.session!.version, settings: { ...current.session!.settings, workspaceDirectory: 'relative' } })).rejects.toThrow('绝对目录')
  await command({ type: 'session.settings', sessionId: id, version: current.session!.version, settings: { ...current.session!.settings, workspaceDirectory: profile } })
  current = await load(id); expect(current.tools.find((tool) => tool.name === 'read_file')!.issue).toBeNull(); expect(current.tools.find((tool) => tool.name === 'web_fetch')!.key).toBe(webKey)
  const second = await command({ type: 'session.create', entityId, title: '无目录会话' }); if (second.kind !== 'session') throw new Error('没有会话')
  expect((await load(second.id)).session!.settings.workspaceDirectory).toBeNull()
  expect((await load(second.id)).tools.find((tool) => tool.name === 'read_file')!.issue).toContain('会话设置')
})
test('配置发布中断在重启时恢复，冲突不会覆盖外部修改', async () => {
  await createDefaultPersona(page)
  const state = await load(), original = state.global, updated = structuredClone(original); updated.revision++; updated.personas[0].name = '恢复发布名称'
  database('publish', updated)
  await app.close(); await launch()
  expect((await load()).global).toEqual(updated); expect((await inspect()).pending).toBe(0)
  database('conflict', original)
  await expect(load()).rejects.toThrow('外部修改冲突')
  expect(JSON.parse(await readFile(join(profile, 'config', 'global', 'config.json'), 'utf8'))).toEqual(updated)
})
test('凭据不进入 JSON 或会话，删除缓存后仍可读取加密凭据', async () => {
  const config = (await load()).global, connectionId = randomUUID()
  config.connections.push({ id: connectionId, name: '凭据隔离连接', kind: 'openai-compatible', baseUrl: endpoint, authMode: 'api-key' })
  await command({ type: 'global.save', config }); await command({ type: 'connection.key', connectionId, key: 'synthetic-global-private-key' })
  const model = { ...config.models.find((item) => item.id === config.defaultModelProfileId)!, id: randomUUID(), connectionId, name: '凭据测试模型' }
  const next = (await load()).global; next.models.push(model); next.defaultModelProfileId = model.id; await command({ type: 'global.save', config: next })
  const { id } = await create('assistant'); await generate(id)
  expect(await readFile(join(profile, 'config', 'global', 'config.json'), 'utf8')).not.toContain('synthetic-global-private-key')
  expect(JSON.stringify(await load(id))).not.toContain('synthetic-global-private-key')
  await app.close(); await rm(join(profile, 'cache'), { recursive: true, force: true }); await launch()
  expect((await load(id)).hasCredential).toBe(true); await generate(id)
})
for (const version of [5, 6]) test(`v${version} 数据分层迁移保留选择、覆盖、旧快照和原数据库`, async () => {
  const id = '22222222-2222-4222-8222-222222222222', before = await load(id), session = before.session!, source = await readFile(join(profile, 'chatsupi.sqlite'))
  expect(before.sessionModel).toMatchObject({ maxTokens: 128, temperature: 0.4 })
  expect(before.global.models.find((model) => model.id === before.global.defaultModelProfileId)!.maxTokens).toBe(256)
  expect(before.global.personas.find((persona) => persona.id === session.settings.userPersonaId)).toMatchObject({ name: '旧全局用户', description: '迁移前的人设背景' })
  expect(JSON.stringify(before.preview)).toContain('保留会话覆盖'); expect(before.runs[0].inputJson).toBe('{"v2":"frozen-input"}')
  expect(before.toolGrants).toHaveLength(0)
  if (version === 6) {
    expect(session.settings.workspaceDirectory).toBe(join(profile, 'legacy-workspace'))
    expect(before.tools.find((tool) => tool.name === 'read_file')!.enabled).toBe(false)
  } else expect(session.settings.workspaceDirectory).toBeNull()
  await app.close(); await launch()
  const restored = await load(id)
  expect(restored.session!.settings).toEqual(session.settings)
  if (version === 6) {
    expect(restored.tools.find((tool) => tool.name === 'read_file')!.enabled).toBe(false)
    expect(restored.toolGrants).toHaveLength(0)
  }
  await generate(id)
  if (version === 6) expect(requests[0].tools?.map((tool) => tool.function.name)).toEqual(['list_directory', 'search_files'])
  expect(await readFile(join(profile, 'chatsupi.sqlite'))).toEqual(source)
  expect((await inspect()).pending).toBe(0)
})
test('v11 升级找回旧版本工具开关，重新启用后重启不再关闭', async () => {
  const { id, entityId } = await create('assistant')
  const entity = (await load()).entities.find((item) => item.id === entityId)!
  const file = { instanceId: randomUUID(), moduleId: 'file-tools', name: '文件', configVersion: 2, enabled: true, config: { read: true, list: true, search: true } }
  const web = { instanceId: randomUUID(), moduleId: 'web-tools', name: '网络', configVersion: 1, enabled: true, config: { provider: 'tavily', search: false, fetch: true } }
  await command({ type: 'entity.save', ...entity, instances: [...entity.instances, file, web], confirmedRemovedIds: [], confirmedSessionIds: [] })
  for (const instance of [file, web]) await command({ type: 'module.include', sessionId: id, version: (await load(id)).session!.version, instanceId: instance.instanceId })
  const session = (await load(id)).session!
  await command({ type: 'session.settings', sessionId: id, version: session.version, settings: { ...session.settings, workspaceDirectory: profile } })
  await app.close()
  database('legacy-tool-switches', { id, keys: [
    [file.instanceId, file.moduleId, '2.0.0', file.configVersion, file.config, 'read', profile],
    [file.instanceId, file.moduleId, '3.0.0', file.configVersion, file.config, 'search', profile],
    [web.instanceId, web.moduleId, '1.0.0', web.configVersion, web.config, 'fetch'],
  ] })
  await launch()
  const state = await load(id)
  expect(state.tools.filter((tool) => !tool.enabled).map((tool) => tool.name)).toEqual(['read_file', 'search_files', 'web_fetch'])
  await generate(id)
  expect(requests[0].tools?.map((tool) => tool.function.name)).toEqual(['list_directory'])

  const current = await load(id)
  await command({ type: 'tool.state', sessionId: id, version: current.session!.version, key: current.tools.find((tool) => tool.name === 'read_file')!.key, enabled: true })
  await app.close(); await launch()
  expect((await load(id)).tools.filter((tool) => !tool.enabled).map((tool) => tool.name)).toEqual(['search_files', 'web_fetch'])
})
test('运行预算界面默认留空，保存和重启后生效，清空后不再注入提示', async () => {
  const { id } = await create('assistant')
  expect((await load()).global.runBudget).toBeUndefined()
  await page.reload(); await openSession(page, '分层会话')
  const openBudget = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await page.getByRole('button', { name: '运行预算', exact: true }).click()
  }
  const labels = ['模型请求上限（次）', '工具调用上限（次）', '运行时间上限（秒）', '单次模型请求超时（秒）', '单工具执行超时（秒）']
  await openBudget()
  for (const label of labels) await expect(page.getByLabel(label, { exact: true })).toHaveValue('')
  for (const [index, value] of ['3', '4', '180', '120', '90'].entries()) await page.getByLabel(labels[index], { exact: true }).fill(value)
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const budget = { requests: 3, calls: 4, milliseconds: 180_000, requestMilliseconds: 120_000, toolMilliseconds: 90_000 }
  expect((await load()).global.runBudget).toEqual(budget)
  await app.close(); await launch(); expect((await load()).global.runBudget).toEqual(budget)
  const run = await generate(id)
  expect(JSON.parse(run.inputJson).resolvedGlobal.runBudget).toEqual(budget)
  expect(run.requests[0].payloadJson).toContain('模型请求已用 1/3 次（含本次请求）')
  expect(JSON.stringify(requests[0])).toContain('工具调用已用 0/4 次')
  expect(JSON.stringify(requests[0])).toContain('单次模型请求超时：120 秒')
  expect(JSON.stringify(requests[0])).toContain('单工具执行超时：90 秒')
  expect(JSON.stringify((await load(id)).session)).not.toContain('[本次运行预算]')
  await openBudget()
  for (const [index, value] of ['3', '4', '180', '120', '90'].entries()) await expect(page.getByLabel(labels[index], { exact: true })).toHaveValue(value)
  await page.getByLabel(labels[2], { exact: true }).fill('1.001')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load()).global.runBudget?.milliseconds).toBe(1001)
  await openBudget(); await expect(page.getByLabel(labels[2], { exact: true })).toHaveValue('1.001')
  for (const label of labels) await page.getByLabel(label, { exact: true }).fill('')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load()).global.runBudget).toBeUndefined()
  await generate(id); expect(JSON.stringify(requests[1])).not.toContain('[本次运行预算]')
  expect((await load(id)).runs.find((item) => item.id === run.id)).toEqual(run)
})

test('单次请求超时按全局配置执行并显示具体原因，清空后重试成功', async () => {
  const { id } = await create('assistant'), config = (await load()).global
  await command({ type: 'global.save', config: { ...config, runBudget: { requestMilliseconds: 1000 } } })
  await page.reload(); await openSession(page, '分层会话')
  responseDelay = 5000
  const session = (await load(id)).session!
  const run = await command({ type: 'generate', sessionId: id, version: session.version }); if (run.kind !== 'run') throw new Error('没有运行')
  await expect.poll(async () => (await load(id)).runs[0]?.status).toBe('failed')
  const failed = (await load(id)).runs[0]
  expect(failed.error).toMatch(/^单次模型请求时间已达 [\d.]+\/1 秒/)
  expect(failed.requests).toHaveLength(1); expect(requests).toHaveLength(1)
  await expect(page.getByTestId('execution-message').getByText(/^单次模型请求时间已达/).filter({ visible: true })).toBeVisible()
  const next = (await load()).global; delete next.runBudget
  await command({ type: 'global.save', config: next }); responseDelay = 0
  const retry = await command({ type: 'retry', sessionId: id, version: (await load(id)).session!.version, runId: run.id }); if (retry.kind !== 'run') throw new Error('没有运行')
  await expect.poll(async () => (await load(id)).runs[0]?.status).toBe('succeeded')
  expect((await load(id)).runs[0].requests[0].payloadJson).not.toContain('[本次运行预算]')
})

test('界面全局添加人设与模型，会话只能选择资源，不显示 Key 或生成参数编辑', async () => {
  const { id } = await create('assistant'); await page.reload(); await openSession(page, '分层会话')
  await page.getByRole('button', { name: '全局设置', exact: true }).click(); await page.getByRole('button', { name: '用户人设', exact: true }).click()
  await page.getByRole('button', { name: '添加用户人设', exact: true }).click(); await page.getByLabel('用户称呼', { exact: true }).last().fill('界面用户')
  await page.getByLabel('用户身份与背景', { exact: true }).last().fill('界面背景')
  await page.getByRole('button', { name: '模型配置', exact: true }).click()
  await page.getByRole('button', { name: /测试连接/ }).click()
  await page.getByRole('button', { name: '手动添加模型', exact: true }).click()
  await page.getByLabel('模型配置名称', { exact: true }).last().fill('界面模型')
  const connectionId = (await load()).global.connections.find((item) => item.name === '测试连接')!.id
  await expect(page.getByRole('heading', { name: '测试连接', exact: true })).toBeVisible()
  await page.getByLabel('供应商模型 ID', { exact: true }).last().fill('test-model')
  await page.getByRole('button', { name: '保存全局设置', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  const state = await load(id)
  expect(state.global.models.find((model) => model.name === '界面模型')!.connectionId).toBe(connectionId)
  await page.getByRole('button', { name: '会话设置', exact: true }).click()
  await page.getByRole('tab', { name: '模型与人设', exact: true }).click()
  await page.getByRole('combobox', { name: '使用模型', exact: true }).selectOption(state.global.models.find((item) => item.name === '界面模型')!.id)
  await page.getByRole('combobox', { name: '使用用户人设', exact: true }).selectOption(state.global.personas.find((item) => item.name === '界面用户')!.id)
  await expect(page.getByLabel('API Key', { exact: true })).toHaveCount(0); await expect(page.getByLabel('最大输出 Token', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '保存会话设置', exact: true }).click(); await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await load(id)).session!.settings.userPersonaId).toBe(state.global.personas.find((item) => item.name === '界面用户')!.id)
})

test('整条删除连接移除全部模型与快捷项，明确替换默认、画面描述和会话模型', async () => {
  const { id } = await create()
  const config = (await load()).global
  const first = config.models.find(m => m.id === config.defaultModelProfileId)!
  const second = { ...first, id: randomUUID(), name: '同连接的第二个模型' }
  const backup = { id: randomUUID(), name: '保留连接', kind: 'openai-compatible' as const, baseUrl: endpoint, authMode: 'none' as const }
  const keep = { ...first, id: randomUUID(), connectionId: backup.id, name: '保留模型' }
  config.connections.push(backup)
  config.models.push(keep)
  const drawing = { id: randomUUID(), name: '插画描述', service: 'openai' as const, model: 'gpt-image-1.5', draftModelProfileId: second.id }
  await command({ type: 'global.save', config: { ...config, models: [...config.models, second], imagePresets: [drawing],
    modelPicker: [{ modelProfileId: second.id }, { modelProfileId: keep.id, folded: true }, { modelProfileId: first.id }] } })
  await page.reload(); await openSession(page, '分层会话')
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: /测试连接/ }).click()
  const edit = settings.getByRole('button', { name: '连接与凭据', exact: true })
  await edit.click()
  const remove = settings.getByRole('button', { name: '删除连接', exact: true })
  await remove.scrollIntoViewIfNeeded(); await expect(remove).toBeInViewport(); await captureWindow(app, test.info().outputPath('connection-remove-action.png'))
  await remove.click()
  const confirm = page.getByRole('alertdialog', { name: '删除模型连接？' })
  await expect(confirm.getByRole('listitem')).toHaveText([first.name, second.name]); await expect(confirm).toContainText(drawing.name)
  await expect(confirm.getByRole('button', { name: '删除连接', exact: true })).toBeDisabled()
  await confirm.getByRole('button', { name: '取消' }).click(); await expect(settings.getByRole('region', { name: /^模型配置 / })).toHaveCount(2)
  await remove.click(); await confirm.getByLabel('替代模型').selectOption(keep.id)
  await captureWindow(app, test.info().outputPath('connection-remove-confirm.png'))
  await confirm.getByRole('button', { name: '删除连接', exact: true }).click()
  await settings.getByRole('button', { name: /保留连接/ }).click()
  if (await edit.getAttribute('aria-expanded') === 'false') await edit.click()
  await expect(remove).toBeDisabled(); expect((await load()).global.connections).toEqual(config.connections)
  await settings.getByRole('button', { name: '保存全局设置', exact: true }).click()
  const sessions = page.getByRole('dialog', { name: '为受影响的会话选择替代模型' })
  await sessions.getByLabel('替代模型').selectOption(keep.id); await sessions.getByRole('button', { name: '切换会话并保存' }).click()
  await expect(settings).toHaveCount(0)
  const saved = await load(id)
  expect(saved.global.connections).toEqual(config.connections.filter(c => c.id !== first.connectionId))
  expect(saved.global.models).toEqual(config.models.filter(m => m.connectionId !== first.connectionId))
  expect(saved.global.modelPicker).toEqual([{ modelProfileId: keep.id, folded: true }])
  expect(saved.global.imagePresets).toEqual([{ ...drawing, draftModelProfileId: keep.id }]); expect(saved.global.defaultModelProfileId).toBe(keep.id)
  expect(saved.session!.settings.modelProfileId).toBe(keep.id)
})
