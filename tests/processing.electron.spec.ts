import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand, Entity } from '@chatsupi/core/chat-contracts'
import type { ProcessingFlow } from '@chatsupi/core/processing'
import { processingFile } from './fixtures/processing'
import { configureModel } from './fixtures/global-config'
import { openEntitySettings } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'
import { captureWindow } from './fixtures/capture-window'

const flow = (entity: Entity) => entity.instances.find(i => i.moduleId === 'processing-flow')!.config.flow as ProcessingFlow
type Kind = '前' | '主' | '核' | '改'
let app: ElectronApplication, page: Page, profile: string, sessionId: string, server: ReturnType<typeof createServer>
let requests: { kind: Kind; body: string }[], pause: Kind | '思考' | null, broken: Kind | null, revise: boolean, release: (() => void) | undefined
const raw = '候选稿：周五开门。', final = '报名周六截止。', thought = '先核对公告里的报名日期。'
const command = (cmd: ChatCommand) => page.evaluate(cmd => window.chatsupiChat.command(cmd), cmd)
const state = () => page.evaluate(id => window.chatsupiChat.load(id), sessionId)
const trace = (runId: string) => page.evaluate(([s, r]) => window.chatsupiChat.processingDetail(s, r), [sessionId, runId])
const kinds = () => requests.map(r => r.kind)
const idle = () => expect.poll(async () => (await state()).active.length).toBe(0)
const sidebarIndicator = () => page.locator('.session-row.selected .session-run-indicator')
async function expectAnimatedPhase(phase: 'preparing' | 'finalizing' | 'attaching') {
  const mark = sidebarIndicator()
  await expect(mark).toBeVisible(); await expect(mark).toHaveAttribute('data-phase', phase)
  expect(await mark.evaluate(el => el.getAnimations({ subtree: true }).length)).toBeGreaterThan(0)
}
async function send(text: string) {
  const s = await state(), r = await command({ type: 'send', sessionId, version: s.session!.version, text })
  if (r.kind !== 'run') throw new Error('未启动生成')
  return r.id
}
async function saveEntity(entity: Entity) {
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
}
async function launch() {
  const env = { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [resolve('apps/desktop')], env }); page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
}
function mockModel() {
  return createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(Buffer.from(part))
    const body = Buffer.concat(parts).toString(), wire = JSON.parse(body), first: string = wire.messages[0].content
    const kind: Kind = !first.includes('只返回一个 JSON 对象') ? '主' : first.includes('编前提要') ? '前' : first.includes('需修订') ? '核' : '改'
    requests.push({ kind, body }); res.writeHead(200, { 'content-type': 'text/event-stream' })
    const event = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ id: 'proc', object: 'chat.completion.chunk', model: wire.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    const waitForRelease = () => new Promise<void>(done => { release = done; res.once('close', done) })
    if (kind === '主' && pause === '思考') {
      res.write(event({ reasoning_content: thought }, null)); await waitForRelease()
      if (res.destroyed) return
    }
    if (kind === '主' && wire.tools?.some((t: { function: { name: string } }) => t.function.name === 'read_file') && !wire.messages.some((m: { role: string }) => m.role === 'tool')) {
      res.write(event({ content: '先核实公告原文。', tool_calls: [{ index: 0, id: 'read-notice', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notice.txt' }) } }] }, null))
      res.end(event({}, 'tool_calls') + 'data: [DONE]\n\n'); return
    }
    const fields = kind === '前' ? { 编前提要: '保留报名日期', 核对项: ['幕后样本：限额待定'] } : kind === '核'
      ? { 需修订: revise, 修改意见: '日期不对', 校对札记: '日期已核对', 待确认: [`留存值${requests.length}`] } : { 定稿: final }
    const output = broken === kind ? '损坏的处理结果' : kind === '主' ? raw : JSON.stringify(fields)
    res.write(event({ content: output }, null))
    if (pause === kind) await waitForRelease()
    if (!res.destroyed) res.end(event({}, 'stop') + 'data: [DONE]\n\n')
  })
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-processing-'))
  requests = []; pause = null; broken = null; revise = true; release = undefined
  server = mockModel(); await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  await launch()
  await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'test-model', baseUrl: `http://127.0.0.1:${address.port}/v1`, authMode: 'none' }, maxTokens: 1024, temperature: null })
  await page.evaluate(async () => {
    const { global } = await window.chatsupiChat.load(null)
    global.chatPreferences.autoSessionTitle = false; await window.chatsupiChat.command({ type: 'global.save', config: global })
  })
  await page.reload()
  await page.getByRole('button', { name: '新建实体', exact: true }).click()
  await page.getByRole('radio', { name: /从文件导入/ }).click()
  await page.getByLabel('导入实体 JSON 文件').setInputFiles({ name: 'flow.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(processingFile())) })
  await expect(page.getByLabel('实体名称')).toHaveValue('流程测试')
  await page.getByRole('button', { name: '创建实体与会话' }).click()
  await expect(page.getByRole('dialog', { name: '新建实体' })).toHaveCount(0)
  sessionId = await page.evaluate(async () => (await window.chatsupiChat.load(null)).sessions.at(-1)!.id)
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('视觉联动：独立选取处理模型，已公开字段随采用版本切换，不单独发请求', async () => {
  const { currentEntity, global } = await state(), entity = currentEntity!
  const extract = { ...global.models.find(m => m.modelId === 'test-model')!, id: randomUUID(), name: '校对专用', modelId: 'visual-extractor' }
  await command({ type: 'global.save', config: { ...global, models: [...global.models, extract] } })
  const producer = entity.instances.find(i => i.moduleId === 'processing-flow')!, { step, id: stepId } = flow(entity).after[0]
  step.model = extract.id
  const field = step.outputs.find(f => f.key === '需修订')!
  field.publish = true; field.retain = false
  const instanceId = randomUUID(), ref = { source: { $instance: stepId }, key: field.key }
  entity.instances.push({ instanceId, name: '校对气氛', moduleId: 'visual-link', enabled: true, configVersion: 1, config: { design: { scenes: [], rules: [
    { name: '有误', when: [{ ref, op: 'eq', value: true }], set: { effect: 'rain' } },
    { name: '确认', when: [{ ref, op: 'eq', value: false }], set: { effect: 'lights' } },
  ] } } })
  await saveEntity(entity)
  await command({ type: 'module.include', sessionId, version: (await state()).session!.version, instanceId })
  expect((await state()).visuals?.look).toEqual({})
  const id = await send('准备公告'); await idle()
  const saved = await state(), messageId = saved.session!.messages.at(-1)!.id
  expect(saved.visuals?.look).toEqual({ effect: 'rain' })
  expect(requests.map(r => JSON.parse(r.body).model)).toEqual(['test-model', 'test-model', 'visual-extractor', 'test-model'])
  revise = false; pause = '核'
  await command({ type: 'regenerate', sessionId, version: saved.session!.version, messageId })
  await expect.poll(kinds).toHaveLength(7)
  expect((await state()).visuals?.look).toEqual({ effect: 'rain' })
  release?.(); await idle()
  expect((await state()).visuals?.look).toEqual({ effect: 'lights' })
  await page.locator(`[data-message-id="${messageId}"]`).getByRole('button', { name: '上一个回复版本' }).click()
  await expect.poll(async () => (await state()).session!.messages.at(-1)?.runId).toBe(id)
  expect((await state()).visuals?.look).toEqual({ effect: 'rain' }); expect(requests).toHaveLength(7)
  await command({ type: 'module.state', sessionId, version: (await state()).session!.version, instanceId: producer.instanceId, state: 'disabled' })
  expect((await state()).visuals?.look).toEqual({})
})

test('处理流程：预览与试运行隔离，调序提示失效引用，模板创建独立步骤', async () => {
  await openEntitySettings(page, '流程测试'); await page.getByRole('tab', { name: '模块装配' }).click()
  await page.getByRole('button', { name: '配置处理流程' }).press('Enter')
  const editor = page.locator('.processing-flow')
  const timeline = editor.getByRole('list', { name: '处理流程' })
  const proof = timeline.getByRole('listitem').filter({ has: page.getByRole('button', { name: '编辑步骤：校对台' }) })
  await expect(proof.getByText('逐项对照用户素材、核对项与模型原答。')).toBeVisible()
  await proof.getByText('详细数据流').press('Enter')
  await expect(proof).toContainText('需修订 → 定稿的运行条件')
  await proof.getByText('详细数据流').press('Enter')
  const branch = timeline.getByRole('group', { name: '模拟条件：校对台 / 需修订' })
  await branch.getByRole('button', { name: /否/ }).press('Enter')
  await expect(timeline).toContainText('模拟跳过')
  await expect(editor).toContainText('最多额外请求 2 次')
  await expect(timeline).toContainText('保留模型原答')
  await branch.getByRole('button', { name: /是/ }).press('Enter')
  await expect(editor).toContainText('最多额外请求 3 次')
  await page.getByLabel('预览操作').selectOption('continue')
  await editor.getByRole('button', { name: '上移定稿' }).press('Enter')
  await expect(editor.getByRole('alert')).toContainText('移到这一步前面')
  await editor.getByRole('button', { name: '下移定稿' }).press('Enter')
  await page.getByLabel('预览操作').selectOption('send')
  await expect(editor.getByRole('alert')).toHaveCount(0)
  await captureWindow(app, test.info().outputPath('flow-wide.png'))
  expect(requests).toHaveLength(0)
  await editor.getByText('试运行整个流程').press('Enter')
  await editor.getByLabel('模拟用户消息').fill('检查公告')
  await branch.getByRole('button', { name: /否/ }).press('Enter')
  await editor.getByRole('button', { name: '开始试运行' }).click()
  await expect(timeline).toContainText('正文已修订 · 附文 1 项')
  await timeline.locator('summary').filter({ hasText: '最终回复' }).press('Enter')
  await expect(timeline.getByText(final, { exact: true })).toBeVisible()
  await expect(timeline).toContainText('需修订：是')
  await timeline.locator('summary').filter({ hasText: '主模型应答' }).press('Enter')
  await expect(timeline.getByText(raw, { exact: true })).toBeVisible()
  await timeline.getByText(final, { exact: true }).evaluate(e => e.scrollIntoView({ block: 'center' }))
  await captureWindow(app, test.info().outputPath('flow-results.png'))
  expect(kinds()).toEqual(['前', '主', '核', '改'])
  expect(requests[1].body).toContain('保留报名日期'); expect(requests[2].body).toContain('幕后样本：限额待定')
  expect(requests[3].body).toContain('日期不对'); expect((await state()).executions).toHaveLength(0)
  revise = false; requests = []
  await editor.getByRole('button', { name: '开始试运行' }).click()
  await expect(timeline).toContainText('条件「需修订」为否')
  await expect(timeline).toContainText('正文未修改')
  expect(kinds()).toEqual(['前', '主', '核']); expect((await state()).session!.messages).toHaveLength(0)
  requests = []; pause = '前'
  await editor.getByRole('button', { name: '开始试运行' }).click()
  await expect.poll(kinds).toEqual(['前'])
  await expect(timeline).toContainText('等待处理模型')
  await captureWindow(app, test.info().outputPath('flow-running.png'))
  await editor.getByRole('button', { name: '停止试运行' }).click()
  await expect(timeline).toContainText('处理已停止')
  await editor.getByRole('button', { name: '返回预览' }).press('Enter')
  expect(kinds()).toEqual(['前']); expect((await state()).executions).toHaveLength(0)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 780))
  await editor.getByText('试运行整个流程').press('Enter')
  await editor.getByRole('button', { name: '在应答后添加步骤' }).press('Enter')
  await editor.getByRole('button', { name: '翻译回复' }).press('Enter')
  await editor.getByLabel('步骤名称').fill('译本')
  await editor.getByRole('button', { name: '收起步骤' }).click()
  await editor.getByRole('switch', { name: '启用步骤：译本' }).press('Space')
  await expect(editor.getByRole('switch', { name: '启用步骤：译本' })).not.toBeChecked()
  expect(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('flow-narrow.png'))
  await page.keyboard.press('Control+s')
  await expect.poll(async () => flow((await state()).currentEntity!).after.at(-1)?.enabled).toBe(false)
})

test('处理流程：预算用尽保留已执行步骤，修改样本清除旧结果', async () => {
  const { global } = await state()
  await command({ type: 'global.save', config: { ...global, runBudget: { requests: 1 } } })
  await page.reload(); await openEntitySettings(page, '流程测试'); await page.getByRole('tab', { name: '模块装配' }).click()
  await page.getByRole('button', { name: '配置处理流程' }).click()
  const editor = page.locator('.processing-flow'), timeline = editor.getByRole('list', { name: '处理流程' })
  await editor.getByRole('button', { name: '查看预算影响「编前提要」' }).press('Enter')
  await expect(editor.getByRole('switch', { name: '启用步骤：编前提要' })).toBeFocused()
  await editor.getByText('试运行整个流程').press('Enter')
  await editor.getByLabel('模拟用户消息').fill('预算只够编前提要')
  await editor.getByRole('button', { name: '开始试运行' }).press('Enter')
  await expect(editor.getByRole('alert')).toBeVisible()
  expect(kinds()).toEqual(['前'])
  expect(requests[0].body).toContain('这是最后一次模型请求')
  await expect(editor.getByRole('alert')).toContainText('模型请求已达 1/1 次')
  await expect(timeline).toContainText('未生成')
  await timeline.locator('summary').filter({ hasText: '编前提要' }).press('Enter')
  await expect(timeline.getByText('保留报名日期', { exact: true })).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 780))
  await editor.getByRole('alert').scrollIntoViewIfNeeded()
  await captureWindow(app, test.info().outputPath('flow-budget.png'))
  expect(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await editor.getByLabel('模拟用户消息').fill('另一份样本')
  await expect(timeline).not.toContainText('保留报名日期')
  await expect(editor.getByRole('button', { name: '编辑步骤：编前提要' })).toBeVisible()
  expect((await state()).executions).toHaveLength(0)
})

test('处理流程：从检查提示修复条件和材料，窄窗键盘增删参考标签', async () => {
  const { global } = await state()
  await command({ type: 'global.save', config: { ...global, runBudget: { requests: 3 } } })
  await page.reload(); await openEntitySettings(page, '流程测试'); await page.getByRole('tab', { name: '模块装配' }).click()
  await page.getByRole('button', { name: '配置处理流程' }).click()
  const editor = page.locator('.processing-flow')
  await expect(editor.getByRole('status')).toContainText('可能超过上限 3 次')
  const proofSwitch = editor.getByRole('switch', { name: '启用步骤：校对台' })
  await proofSwitch.press('Space')
  await editor.getByRole('alert').getByRole('button', { name: '前往「校对台」' }).press('Enter')
  await expect(proofSwitch).toBeFocused(); await page.keyboard.press('Space')
  await editor.getByRole('button', { name: /编辑输出与去向/ }).press('Enter')
  await editor.getByLabel('字段名').first().fill('要重写')
  await editor.getByText('试运行整个流程').press('Enter')
  await editor.getByLabel('模拟用户消息').fill('样本')
  await expect(editor.getByRole('button', { name: '开始试运行' })).toBeDisabled()
  await editor.getByRole('alert').getByRole('button', { name: '前往「定稿」' }).press('Enter')
  const condition = editor.getByLabel('执行条件')
  await expect(condition).toBeFocused()
  await condition.selectOption({ label: '仅当「校对台 / 要重写」为是' })
  await expect(editor.getByRole('button', { name: '开始试运行' })).toBeEnabled()
  await editor.getByText('试运行整个流程').press('Enter')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 780))
  const chip = editor.getByRole('button', { name: '移除参考：校对台 / 修改意见' })
  await chip.press('Enter'); await expect(chip).toHaveCount(0)
  await expect(editor.getByRole('status')).toContainText('没有步骤引用')
  await editor.getByRole('button', { name: '选择内容' }).press('Enter')
  await editor.getByRole('button', { name: '校对台 / 修改意见', exact: true }).press('Enter')
  await expect(chip).toBeVisible()
  await editor.getByRole('button', { name: '模型原答', exact: true }).press('Enter')
  await expect(editor.getByRole('button', { name: '移除参考：模型原答' })).toBeVisible()
  await editor.getByLabel(/最近有效历史条数/).fill('3')
  expect(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('flow-inputs.png'))
  await editor.getByRole('button', { name: '收起选择器' }).press('Enter')
  await page.keyboard.press('Control+s')
  await expect.poll(async () => flow((await state()).currentEntity!).after[1].step).toMatchObject({ raw: true, history: 3, condition: { key: '要重写' }, fields: [{ key: '修改意见' }] })
  expect(requests).toHaveLength(0)
})

async function useDarkBackground() {
  const { global } = await state()
  const bytes = await app.evaluate(({ nativeImage }) => Array.from(nativeImage.createFromBitmap(Buffer.alloc(200 * 200 * 4, Buffer.from([110,70,40,255])), { width: 200, height: 200 }).toPNG()))
  const background = await page.evaluate(data => window.chatsupiImages.importImage(new Uint8Array(data)), bytes)
  await command({ type: 'global.save', config: { ...global, appearance: { theme: 'dark', background } } })
}

test('空白流程选用精细创作，保留条件和步骤开关，兼容深色背景', async () => {
  const entity = (await state()).currentEntity!
  const owner = entity.instances.find(i => i.moduleId === 'processing-flow')!
  owner.config.flow = { before: [], after: [] }
  await saveEntity(entity)
  await useDarkBackground()
  await page.reload(); await openEntitySettings(page, '流程测试'); await page.getByRole('tab', { name: '模块装配' }).click()
  await page.getByRole('button', { name: '配置处理流程' }).click()
  await page.getByRole('button', { name: '精细创作' }).press('Enter')
  await expect(page.getByRole('group', { name: '模拟条件：检查回复 / 需修订' })).toBeVisible()
  await page.getByRole('group', { name: '模拟条件：检查回复 / 需修订' }).getByRole('button', { name: /是/ }).press('Enter')
  await captureWindow(app, test.info().outputPath('flow-template-dark.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect.poll(async () => flow((await state()).currentEntity!).after.length).toBe(2)
  const { after } = flow((await state()).currentEntity!)
  expect(after[1].step.condition?.source.$instance).toEqual(after[0].id)
  await openSession(page, (await state()).session!.title)
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByText('模块参与', { exact: true }).click()
  await page.getByText(/流程步骤 ·/).press('Enter')
  await page.getByLabel('定稿的步骤状态').selectOption('disabled')
  await expect(page.getByLabel('定稿的步骤状态')).toHaveValue('disabled')
  await captureWindow(app, test.info().outputPath('flow-session.png'))
  const s = await state()
  const preview = await page.evaluate(q => window.chatsupiChat.previewInput(q), { type: 'send' as const, sessionId, version: s.session!.version, text: '不发送' })
  expect(preview.ok && preview.processing).toHaveLength(2)
  expect(requests).toHaveLength(0)
})

test('导入成品，候选稿按需查看，定稿、字段与记录跟随版本', async () => {
  const first = await state(), query = { type: 'send' as const, text: '为读者写一句报名通知，周六截止。', sessionId, version: first.session!.version }
  const preview = await page.evaluate(q => window.chatsupiChat.previewInput(q), query)
  expect(preview.ok && preview.processing).toHaveLength(3); expect(requests).toEqual([])
  pause = '改'; const id = await send(query.text)
  await expect.poll(kinds).toEqual(['前', '主', '核', '改'])
  const live = page.getByTestId('streaming-message')
  await expect(live.getByTestId('generation-status')).toHaveText('定稿')
  await expect(live.getByText(raw, { exact: true })).not.toBeVisible()
  await live.getByText('查看未定稿').click(); await expect(live.getByText(raw, { exact: true })).toBeVisible()
  pause = null; release?.(); await idle()
  const s = await state(), msg = s.session!.messages.at(-1)!
  expect(msg.text).toBe(final); expect(s.session!.messages[0].text).toBe(query.text)
  expect(requests[1].body).toContain('保留报名日期'); expect(requests[1].body).not.toContain('幕后样本'); expect(requests[2].body).toContain('幕后样本')
  const card = page.locator(`[data-message-id="${msg.id}"]`)
  await expect(card.getByText(final, { exact: true })).toBeVisible()
  await expect(card.getByText('日期已核对', { exact: true })).not.toBeVisible()
  const attachment = card.getByRole('button', { name: '查看校对札记', exact: true })
  const recordLink = card.getByRole('button', { name: /处理记录.*正文已修订/ })
  await expect(recordLink).toContainText('输入有调整 · 正文已修订 · 附文 1 项')
  await expect(recordLink).toHaveAttribute('aria-haspopup', 'dialog')
  await captureWindow(app, test.info().outputPath('reply.png'))
  await attachment.press('Enter'); await expect(card.getByText('日期已核对', { exact: true })).toBeVisible()
  await recordLink.click()
  const dialog = page.getByRole('dialog', { name: '生成记录' })
  await expect(dialog.getByText('主模型应答', { exact: true })).toBeVisible()
  await expect(dialog.getByText('幕后样本：限额待定', { exact: true })).not.toBeVisible()
  await captureWindow(app, test.info().outputPath('record.png'))
  await dialog.getByText('定稿', { exact: true }).click(); await dialog.getByRole('button', { name: '定稿正文 · 查看差异' }).press('Enter')
  await expect(dialog.getByText(raw, { exact: true }).filter({ visible: true })).toHaveCount(1)
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  revise = false; await command({ type: 'regenerate', sessionId, version: s.session!.version, messageId: msg.id }); await idle()
  expect((await state()).session!.messages.at(-1)!.text).toBe(raw); expect(kinds().slice(4)).toEqual(['前', '主', '核'])
  await card.getByRole('button', { name: '上一个回复版本' }).click()
  await expect.poll(async () => (await state()).session!.messages.at(-1)!.runId).toBe(id); expect(requests).toHaveLength(7)
  await send('继续讨论'); await idle()
  expect(requests[7].body).toContain('留存值3'); expect(requests[7].body).not.toContain('留存值7')
  expect(requests[8].body).toContain(final); expect(requests[8].body).not.toContain('留存值3')
})

test('正文优先把处理记录、附文和正则原文收在同一处，切换版本不沿用展开状态', async () => {
  const entity = (await state()).currentEntity!, instanceId = randomUUID()
  entity.replyDisplayMode = 'body-first'
  entity.instances.push({ instanceId, moduleId: 'regex-processing', configVersion: 1, enabled: true, name: '显示替换', config: { rules: [
    { id: randomUUID(), name: '显示星期', pattern: '周六', replacement: '星期六', flags: 'g', enabled: true, target: 'display', minDepth: null, maxDepth: null },
  ] } })
  await saveEntity(entity)
  await command({ type: 'module.include', sessionId, version: (await state()).session!.version, instanceId })
  pause = '前'; await send('写报名通知。')
  const live = page.getByTestId('streaming-message'), progress = live.locator('.activity-toggle')
  await expect(progress).toContainText('编前提要')
  await expect(progress).toHaveCount(1)
  await expect(live.getByRole('button', { name: /本轮详情/ })).toHaveCount(0)
  await progress.press('Enter')
  await expect(live.getByText('待开始', { exact: true })).toBeVisible()
  pause = '主'; release?.()
  await expect(progress).toContainText('正在生成回复')
  await expect(live.getByText(raw, { exact: true })).toBeHidden()
  pause = '核'; release?.()
  await expect(progress).toContainText('校对台')
  await expect(live.getByRole('region', { name: '本轮处理记录' })).toBeVisible()
  await expect(progress).toHaveAttribute('aria-expanded', 'true')
  await expect(live.locator('.activity-toggle')).toHaveCount(1)
  await live.getByRole('button', { name: '查看未定稿' }).press('Enter')
  await expect(live.getByText(raw, { exact: true })).toBeVisible()
  await captureWindow(app, test.info().outputPath('body-first-draft.png'))
  await progress.press('Space'); await expect(live.getByText(raw, { exact: true })).toBeHidden()
  pause = null; release?.(); await idle()
  const messageId = (await state()).session!.messages.at(-1)!.id
  const card = page.locator(`[data-message-id="${messageId}"]`)
  const details = card.getByRole('button', { name: '本轮详情', exact: true })
  const impact = card.getByText(/输入有调整|正文已修订|正文未改|附文 1 项/)
  await expect(card.getByText('报名星期六截止。', { exact: true })).toBeVisible()
  await expect(details).toHaveText('本轮详情')
  await expect(impact).toBeHidden()
  await captureWindow(app, test.info().outputPath('body-first-done.png'))
  await expect(card.getByRole('button', { name: /查看原文|查看校对札记|处理记录/ })).toHaveCount(0)
  await details.press('Enter')
  await card.getByRole('button', { name: '正则处理 · 查看原文' }).click()
  await expect(card.getByText(final, { exact: true })).toBeVisible()
  await card.getByRole('button', { name: '查看校对札记' }).click()
  await expect(card.getByText('日期已核对', { exact: true })).toBeVisible()
  await card.getByRole('button', { name: '处理记录', exact: true }).click()
  await expect(card.getByRole('region', { name: '本轮处理记录' })).toBeVisible()
  await expect(impact).toHaveText('输入有调整 · 正文已修订 · 附文 1 项')
  revise = false
  await command({ type: 'regenerate', sessionId, version: (await state()).session!.version, messageId }); await idle()
  await expect(card.getByText(raw, { exact: true })).toBeVisible()
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await useDarkBackground()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(480, 680))
  await page.reload(); await openSession(page, (await state()).session!.title)
  await expect(card.getByText(raw, { exact: true })).toBeVisible()
  await expect(details).toHaveText('本轮详情')
  await expect(impact).toBeHidden()
  await captureWindow(app, test.info().outputPath('body-first-done-narrow.png'))
  await details.press('Enter')
  await card.getByRole('button', { name: '处理记录', exact: true }).press('Space')
  await expect(impact).toHaveText('输入有调整 · 正文未改 · 附文 1 项')
  await impact.scrollIntoViewIfNeeded()
  expect(await page.locator('.message-list').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('body-first-record-narrow.png'))
  await card.getByRole('button', { name: '上一个回复版本' }).click()
  await expect(card.getByText('报名星期六截止。', { exact: true })).toBeVisible()
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(impact).toBeHidden()
  for (const replyDisplayMode of ['chronological', 'compact'] as const) {
    await page.getByRole('button', { name: '会话设置', exact: true }).click()
    await page.getByRole('button', { name: '设置分类', exact: true }).press('Enter')
    await page.getByRole('tab', { name: '对话显示', exact: true }).click()
    await page.getByRole('combobox', { name: '回复展示', exact: true }).selectOption(replyDisplayMode)
    await page.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /处理记录.*输入有调整.*正文已修订.*附文 1 项/ })).toBeVisible()
    await expect(details).toHaveCount(0)
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await captureWindow(app, test.info().outputPath(`${replyDisplayMode}-summary-narrow.png`))
  }
  expect(requests).toHaveLength(7)
})

test('有定稿步骤时，重新生成和重试隐藏旧正文，取消或失败后恢复，续写保留原文', async () => {
  await send('请写一句报名通知。'); await idle()
  const reply = page.getByRole('article', { name: '流程测试的回复' })
  const original = reply.getByText(final, { exact: true }), live = reply.getByTestId('streaming-message')
  const note = reply.getByRole('button', { name: '查看校对札记', exact: true })
  const copy = reply.getByRole('button', { name: '复制', exact: true })
  await expect(original).toBeVisible()
  await expect(note).toBeVisible()

  pause = '前'
  await reply.getByRole('button', { name: '重新生成', exact: true }).click()
  await expect(live.getByTestId('generation-status')).toHaveText('编前提要')
  await expect(original).not.toBeVisible()
  await expect(note).toHaveCount(0)
  await expect(copy).toBeDisabled()
  await expect(reply.getByRole('button', { name: /处理记录.*正文已修订/ })).toHaveCount(0)
  await page.getByRole('button', { name: '停止生成' }).click(); await idle()
  await expect(original).toBeVisible()
  await expect(note).toBeVisible()
  await expect(copy).toBeEnabled()

  pause = '核'; broken = '改'
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(live.getByTestId('generation-status')).toHaveText('校对台')
  await expect(original).not.toBeVisible()
  await expect(note).toHaveCount(0)
  await live.getByRole('button', { name: '查看未定稿' }).press('Enter')
  await expect(live.getByText(raw, { exact: true })).toBeVisible()
  pause = null; release?.(); await idle()
  await expect(reply.getByRole('button', { name: '只重试定稿' })).toBeVisible()
  await expect(original).toBeVisible()

  broken = null; pause = '改'
  await reply.getByRole('button', { name: '续写', exact: true }).click()
  await expect(live.getByTestId('generation-status')).toHaveText('定稿')
  await expect(original).toBeVisible()
  pause = null; release?.(); await idle()
})

test('处理步骤只把显式选择的公开内容交给本步模型，来源停用时不发送', async () => {
  const initial = await state(), entity = initial.currentEntity!
  const character = initial.modules.find(m => m.moduleId === 'character')!, id = randomUUID()
  const pre = flow(entity).before[0].step
  pre.contentInputs = [{ source: { $instance: id }, key: 'alternate_openings' }]
  entity.instances.push({ name: '手册', moduleId: character.moduleId, configVersion: character.configVersion, instanceId: id, enabled: true,
    config: { ...character.defaultConfig, alternateOpenings: ['只给编前看的备选文本'] } })
  await saveEntity(entity)
  await command({ type: 'module.include', sessionId, version: (await state()).session!.version, instanceId: id })
  const run = await send('准备公告'); await idle()
  expect(requests[0].body).toContain('只给编前看的备选文本')
  expect(requests.slice(1).every(req => !req.body.includes('只给编前看的备选文本'))).toBe(true)
  expect((await trace(run)).attempts[0].material).toContainEqual({ label: '手册 · 备选开场白模板', value: ['只给编前看的备选文本'] })
  await command({ type: 'module.state', sessionId, version: (await state()).session!.version, instanceId: id, state: 'disabled' })
  requests = []; const failed = await send('再次准备'); await idle()
  expect((await trace(failed)).attempts[0].note).toContain('来源模块已停用')
  expect(requests).toEqual([])
})

test('处理进度跟随当前步骤，减弱动态效果时保留状态', async () => {
  const { global } = await state()
  await command({ type: 'global.save', config: { ...global, appearance: { background: null, ...global.appearance, theme: 'system' } } })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  pause = '前'; await send('为读者写一句报名通知，周六截止。')
  const live = page.getByTestId('streaming-message'), status = live.getByTestId('generation-status')
  const toggle = live.getByRole('button', { name: /编前提要/ }), steps = live.getByRole('region', { name: '本轮处理记录' })
  await expectAnimatedPhase('preparing'); await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(steps).not.toBeVisible(); await captureWindow(app, test.info().outputPath('preparing.png'))
  await toggle.click(); await expect(steps.getByText('待开始', { exact: true })).toBeVisible()
  await expect(steps.getByRole('listitem')).toHaveCount(2)
  expect((await steps.boundingBox())!.x - (await toggle.boundingBox())!.x).toBeCloseTo(24, 0)
  await captureWindow(app, test.info().outputPath('steps.png'))
  await toggle.press('Enter'); await expect(steps).not.toBeVisible()
  await page.emulateMedia({ reducedMotion: 'reduce' }); await expect(sidebarIndicator()).toBeVisible()
  await expect.poll(() => sidebarIndicator().evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await expect(status).toHaveText('编前提要')
  expect(await status.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  pause = '主'; release?.(); await expect(status).toHaveText('正在生成回复')
  pause = '核'; release?.(); await expect(status).toHaveText('校对台'); await expectAnimatedPhase('finalizing')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 760))
  await page.emulateMedia({ colorScheme: 'dark' }); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const proof = live.getByRole('button', { name: /校对台/ }), candidate = live.getByText(raw, { exact: true })
  await proof.click(); await expect(steps.getByText('等待处理模型')).toBeVisible()
  await expect(candidate).not.toBeVisible()
  expect((await steps.boundingBox())!.x - (await proof.boundingBox())!.x).toBeCloseTo(22, 0)
  expect(await live.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('steps-narrow-dark.png'))
  await live.getByRole('button', { name: '查看未定稿' }).press('Enter'); await expect(candidate).toBeVisible()
  await expect(steps).toBeVisible(); await proof.press('Enter'); await expect(steps).not.toBeVisible()
  await expect(candidate).toBeVisible(); await live.getByRole('button', { name: '收起未定稿' }).press('Space'); await expect(candidate).not.toBeVisible()
  pause = '改'; release?.(); await expect(status).toHaveText('定稿')
  pause = null; release?.(); await idle(); await expect(status).toHaveCount(0)
})

test('主模型思考时只显示思考状态，步骤图保持展开', async () => {
  pause = '前'; await send('请写一句报名通知。')
  const reply = page.getByRole('article', { name: '助手执行记录' })
  const status = reply.getByTestId('generation-status').filter({ visible: true })
  const steps = reply.getByRole('region', { name: '本轮处理记录' })
  await reply.getByRole('button', { name: /编前提要/ }).click()
  await expect(steps.getByText('待开始')).toBeVisible()

  pause = '思考'; release?.()
  const thinking = reply.getByRole('button', { name: '思考中', exact: true })
  await expect(thinking).toBeVisible()
  await expect(status).toHaveText(['思考中'])
  await expect(reply.getByRole('button', { name: '处理记录', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(steps.getByText('1 次请求')).toBeVisible()
  await captureWindow(app, test.info().outputPath('thinking.png'))
  await thinking.press('Enter'); await expect(reply.getByText(thought, { exact: true })).toBeVisible()

  pause = '主'; release?.(); await expect(status).toHaveText(['正在生成回复'])
  await expect(reply.getByRole('button', { name: '思考内容', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(steps).toBeVisible(); await expect(reply.getByText(raw, { exact: true })).not.toBeVisible()
  pause = '核'; release?.(); await expect(status).toHaveText(['校对台'])
  pause = null; release?.(); await idle()
})

test('前处理失败不发主请求，定稿失败可重启后只重试或采用原答', async () => {
  broken = '前'; await send('只提交一次'); await idle(); let s = await state()
  expect(s.executions.at(-1)!.error).toContain('主模型尚未收到请求'); expect(kinds()).toEqual(['前'])
  const failed = page.getByTestId('execution-message')
  await expect(failed.getByRole('paragraph').filter({ hasText: '主模型尚未收到请求' })).toBeVisible()
  await failed.getByRole('button', { name: '查看这次处理记录' }).press('Enter')
  await expect(failed.getByRole('region', { name: '本轮处理记录' }).getByText('未完成', { exact: true })).toBeVisible()
  broken = '改'; await command({ type: 'retry', sessionId, version: s.session!.version, runId: s.executions.at(-1)!.id }); await idle(); s = await state()
  expect(s.session!.messages.map(m => m.text)).toEqual(['只提交一次']); expect(kinds()).toEqual(['前', '前', '主', '核', '改'])
  const runId = s.executions.at(-1)!.id
  await app.close(); await launch(); broken = null
  await command({ type: 'processing.recover', action: 'retry', sessionId, version: s.session!.version, runId }); await idle(); s = await state()
  expect(s.session!.messages.at(-1)!.text).toBe(final); expect(kinds().slice(5)).toEqual(['改'])
  expect((await trace(runId)).attempts.filter(a => a.name === '定稿').map(a => a.state)).toEqual(['failed', 'done'])
  broken = '改'; await command({ type: 'regenerate', sessionId, version: s.session!.version, messageId: s.session!.messages.at(-1)!.id }); await idle(); s = await state()
  expect(s.session!.messages.at(-1)!.text).toBe(final)
  const count = requests.length
  await command({ type: 'processing.recover', action: 'adopt', sessionId, version: s.session!.version, runId: s.executions.at(-1)!.id }); await idle()
  const adopted = await state(); expect(adopted.session!.messages.at(-1)!.text).toBe(raw)
  expect(adopted.executions.at(-1)!.processing?.attachments).toEqual([]); expect(requests).toHaveLength(count)
})

test('正文优先在定稿后继续显示附加处理，失败时可直接补跑', async () => {
  const entity = (await state()).currentEntity!
  entity.replyDisplayMode = 'body-first'; flow(entity).after.at(-1)!.enabled = false
  await saveEntity(entity)
  pause = '核'; broken = '核'; await send('整理校对札记')
  const row = page.getByRole('article', { name: '流程测试的回复' })
  const details = row.locator('.activity-toggle')
  await expect(row.getByText(raw, { exact: true })).toBeVisible()
  await expect(details).toContainText('校对台')
  await expect(row.locator('.activity-toggle')).toHaveCount(1)
  pause = null; release?.(); await idle()
  const retry = row.getByRole('button', { name: '重试附加处理' })
  await expect(retry).toBeVisible(); await expect(details).toHaveAttribute('aria-expanded', 'false')
  await expect(details).toHaveText('本轮详情')
  await details.press('Enter')
  await expect(row.getByRole('region', { name: '本轮处理记录' })).toBeVisible()
  await details.press('Space')
  await captureWindow(app, test.info().outputPath('body-first-recovery.png'))
  broken = null; pause = '核'; await retry.press('Enter')
  await expect(details).toContainText('附加处理')
  await expect(row.getByText(raw, { exact: true })).toBeVisible()
  pause = null; release?.(); await idle()
  await expect(details).toHaveText('本轮详情'); await expect(retry).toBeHidden()
  await details.press('Enter')
  await row.getByRole('button', { name: '处理记录', exact: true }).press('Space')
  await expect(row.getByRole('region', { name: '本轮处理记录' })).toContainText('附文 1 项')
  expect(kinds()).toEqual(['前', '主', '核', '核'])
})

test('临时替换只对本轮生效，附文失败不挡正文，设置可单独试跑', async () => {
  const s = await state(), entity = s.currentEntity!, pre = flow(entity).before[0].step
  const base = s.global.models.find(m => m.id === s.session!.settings.modelProfileId)!
  const reviewModel = { ...base, id: randomUUID(), name: '单独的校对模型', modelId: 'proofreader' }
  s.global.models.push(reviewModel); await command({ type: 'global.save', config: s.global })
  const proof = flow(entity).after[0].step
  proof.model = reviewModel.id; pre.outputs[0].to = 'user'; flow(entity).after.at(-1)!.enabled = false; await saveEntity(entity)
  pause = '核'; broken = '核'; const id = await send('请保留我的原话')
  await expectAnimatedPhase('attaching')
  const reply = page.getByRole('article', { name: '流程测试的回复' })
  await expect(reply.getByText(raw, { exact: true })).toBeVisible()
  await expect(reply.getByTestId('generation-status')).toContainText('校对台')
  pause = null; release?.(); await idle(); let current = await state()
  expect(current.session!.messages[0].text).toBe('请保留我的原话'); expect(requests[1].body).not.toContain('请保留我的原话'); expect(requests[1].body).toContain('保留报名日期')
  expect(JSON.parse(requests[2].body).model).toBe('proofreader'); expect(requests[2].body).toContain('请保留我的原话')
  expect(current.session!.messages.at(-1)!.text).toBe(raw); expect(current.executions.at(-1)?.processing?.recovery).toBe('extra')
  broken = null; await page.getByRole('button', { name: '重试附加处理' }).click(); await idle(); current = await state()
  expect(current.executions.at(-1)?.processing?.attachments).toEqual([{ instanceId: expect.any(String), label: '校对札记', text: '日期已核对' }]); expect(kinds()).toEqual(['前', '主', '核', '核'])
  expect(current.session!.messages.at(-1)!.runId).toBe(id)
  await openEntitySettings(page, '流程测试'); await page.getByRole('tab', { name: '模块装配' }).click()
  await page.getByRole('button', { name: '配置处理流程' }).click()
  await page.getByRole('button', { name: '编辑步骤：编前提要' }).press('Enter')
  await page.getByText('试跑此步', { exact: true }).first().click()
  await page.getByLabel('测试素材').fill('试跑不改会话'); await page.getByRole('button', { name: '试跑此步' }).click()
  await expect(page.locator('.processor-editor pre').first()).toContainText('保留报名日期'); expect((await state()).executions).toHaveLength(1)
  expect(requests.at(-1)!.body).toContain('试跑不改会话'); expect(requests.at(-1)!.body).not.toContain('请保留我的原话')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 780))
  await page.locator('.processor-editor summary').filter({ hasText: '高级设置' }).press('Enter')
  const legend = page.getByText('输出与去向', { exact: true }); await legend.scrollIntoViewIfNeeded()
  const editor = page.locator('.flow-step .processor-editor'); expect(await editor.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  await captureWindow(app, test.info().outputPath('editor-narrow.png'))
})

test('重试附加处理只针对已采用的版本，切回旧版仍能补跑，不重发主请求', async () => {
  const entity = (await state()).currentEntity!
  flow(entity).after.at(-1)!.enabled = false
  await saveEntity(entity)
  broken = '核'
  const first = await send('生成两版公告。'); await idle()
  const row = page.getByRole('article', { name: '流程测试的回复' })
  const retry = row.getByRole('button', { name: '重试附加处理' })
  await expect(retry).toBeVisible()
  broken = null
  await row.getByRole('button', { name: '重新生成', exact: true }).press('Enter'); await idle()
  await expect(row.getByTestId('reply-versions')).toContainText('2 / 2')
  await expect(retry).toHaveCount(0)
  const count = requests.length
  await row.getByRole('button', { name: '上一个回复版本' }).press('Enter')
  await expect(row.getByTestId('reply-versions')).toContainText('1 / 2')
  await expect(retry).toBeVisible()
  await retry.press('Enter'); await idle()
  await expect(row.getByRole('button', { name: '查看校对札记' })).toBeVisible()
  expect(kinds().slice(count)).toEqual(['核'])
  expect((await state()).session!.messages.at(-1)?.runId).toBe(first)
})

test('停止前处理不发主请求，前后处理共用本轮预算，补跑重新计数', async () => {
  pause = '前'; const first = await send('请核对公告')
  await expect.poll(kinds).toEqual(['前']); await page.getByRole('button', { name: '停止生成', exact: true }).click(); await idle()
  let s = await state(); expect(s.executions.at(-1)!.status).toBe('cancelled'); expect(kinds()).toEqual(['前'])
  pause = null; s.global.runBudget = { requests: 2 }; await command({ type: 'global.save', config: s.global })
  await command({ type: 'retry', runId: first, sessionId, version: s.session!.version }); await idle(); s = await state()
  expect(kinds()).toEqual(['前', '前', '主']); expect(s.session!.messages.map(m => m.text)).toEqual(['请核对公告'])
  const run = s.executions.at(-1)!; expect(run.processing?.recovery).toBe('draft')
  const record = await trace(run.id); expect(record.attempts.find(a => a.name === '校对台')?.note).toContain('2/2')
  await page.getByRole('button', { name: '只重试定稿' }).click(); await idle(); s = await state()
  expect(s.session!.messages.at(-1)!.text).toBe(final); expect(kinds().slice(3)).toEqual(['核', '改'])
})

test('授权在定稿前可见，补跑不重发工具，定稿替代整次主应答', async () => {
  const s = await state(), entity = s.currentEntity!, def = s.modules.find(m => m.moduleId === 'file-tools')!, instanceId = randomUUID()
  const folder = join(profile, 'materials'); await mkdir(folder); await writeFile(join(folder, 'notice.txt'), '材料专用标记：周六截止')
  entity.instances.push({ instanceId, moduleId: def.moduleId, configVersion: def.configVersion, name: '读公告原文', enabled: true, config: { ...def.defaultConfig, list: false, search: false } })
  await saveEntity(entity); await command({ type: 'module.include', sessionId, version: (await state()).session!.version, instanceId })
  const session = (await state()).session!; await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, workspaceDirectory: folder } })
  broken = '改'; pause = '改'; const id = await send('按资料写通知')
  const approve = page.getByRole('button', { name: '允许这次调用', exact: true }); await expect(approve).toBeVisible()
  await expect(page.getByTestId('streaming-message').getByRole('button', { name: '处理记录', exact: true })).toBeVisible()
  await expect(page.getByText('先核实公告原文。', { exact: true })).not.toBeVisible(); await approve.click()
  const progress = page.getByRole('button', { name: /^定稿，应答后处理$/ }), tool = page.getByTestId('tool-call').locator('.tool-heading')
  await expect(progress).toBeVisible(); await expect(tool).toContainText('成功')
  const shape = (el: Element) => { const s = getComputedStyle(el); return [s.fontSize, s.minHeight, s.borderRadius, s.borderTopWidth] }
  expect(await progress.evaluate(shape)).toEqual(await tool.evaluate(shape))
  expect((await progress.boundingBox())!.x).toBeCloseTo((await tool.boundingBox())!.x, 0)
  await progress.click(); await expect(page.getByRole('region', { name: '本轮处理记录' }).getByText('2 次请求')).toBeVisible()
  await captureWindow(app, test.info().outputPath('steps-with-tool.png'))
  pause = null; release?.(); await idle()
  expect(kinds()).toEqual(['前', '主', '主', '核', '改']); expect(requests[2].body).toContain('材料专用标记')
  expect((await trace(id)).raw).toBe(`先核实公告原文。\n\n${raw}`)
  broken = null; await page.getByRole('button', { name: '只重试定稿' }).click(); await idle()
  const saved = await state(); expect(saved.session!.messages.at(-1)!.text).toBe(final); expect(kinds().slice(5)).toEqual(['改'])
  expect(saved.toolCalls.map(c => c.status)).toEqual(['succeeded']); expect(saved.toolCalls[0].result).toContain('材料专用标记')
  expect((await trace(id)).mainRequests).toEqual([2, 3])
})

test('从主模型的工具断点继续时复用发送前结果，仍按原触发条件定稿', async () => {
  const s = await state(), entity = s.currentEntity!, def = s.modules.find(m => m.moduleId === 'file-tools')!, instanceId = randomUUID()
  const folder = join(profile, 'checkpoint'); await mkdir(folder); await writeFile(join(folder, 'notice.txt'), '断点材料')
  entity.instances.push({ instanceId, moduleId: def.moduleId, configVersion: def.configVersion, name: '读公告原文', enabled: true, config: def.defaultConfig })
  await saveEntity(entity); await command({ type: 'module.include', sessionId, version: (await state()).session!.version, instanceId })
  const session = (await state()).session!; await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, workspaceDirectory: folder } })
  pause = '主'; const id = await send('按资料写通知')
  await page.getByRole('button', { name: '允许这次调用', exact: true }).click()
  await expect.poll(kinds).toEqual(['前', '主', '主'])
  await command({ type: 'stop', sessionId, runId: id }); await idle()
  pause = null
  await page.getByRole('button', { name: '从断点继续', exact: true }).click(); await idle()
  const done = await state()
  expect(kinds()).toEqual(['前', '主', '主', '主', '核', '改'])
  expect(requests[3].body).toContain('保留报名日期')
  expect(requests[3].body).toContain('断点材料')
  expect(done.toolCalls).toHaveLength(1)
  expect(done.session!.messages.at(-1)!.text).toBe(final)
})

test('历史替换保留聊天原文，续写只定稿新增部分', async () => {
  await send('最初的用户原文'); await idle()
  const s = await state(), entity = s.currentEntity!, pre = flow(entity).before[0].step
  pre.outputs[0].to = 'history'; pre.history = 2; await saveEntity(entity)
  const id = await send('写第二段'); await idle(); let current = await state()
  expect(current.session!.messages.map(m => m.text)).toEqual(['最初的用户原文', final, '写第二段', final])
  const frozen = await page.evaluate(async s => JSON.parse((await window.chatsupiChat.history({ sessionId: s, before: null })).runs[0].inputJson), sessionId)
  expect(JSON.stringify(frozen.compiled.messages)).not.toContain('最初的用户原文'); expect(JSON.stringify(frozen.compiled.messages)).toContain('保留报名日期')
  expect(requests[5].body).not.toContain('最初的用户原文'); expect(requests[5].body).not.toContain(final); expect(requests[5].body).toContain('写第二段')
  expect((await trace(id)).attempts[0].changes).toContainEqual({ label: '替换所读历史 · 2 条', before: `最初的用户原文\n\n${final}`, after: '保留报名日期' })
  await command({ type: 'continue', sessionId, version: current.session!.version, messageId: current.session!.messages.at(-1)!.id }); await idle(); current = await state()
  const extended = current.session!.messages.at(-1)!; expect(extended.text).toBe(final + final)
  const addition = await trace(extended.runId!); expect(addition.final).toBe(final); expect(addition.raw).toBe(raw)
})
