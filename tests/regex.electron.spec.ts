import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import type { RegexRule } from '@chatsupi/core/regex-contracts'
import { configureModel } from './fixtures/global-config'
import { openEntityModules } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'
import { captureWindow } from './fixtures/capture-window'

let app: ElectronApplication, page: Page, profile: string, sessionId: string, instanceId: string
let server: ReturnType<typeof createServer>, release: (() => void) | undefined, hold: boolean
let requests: { messages: { role: string; content: string }[] }[]
const answer = (index: number) => `终端噪声\n<content>极其正文 ${index}</content>\n<summary>摘要${index}</summary>`
const rule = (name: string, pattern: string, replacement: string, target: RegexRule['target'], minDepth: number | null = null): RegexRule => ({
  id: randomUUID(), name, pattern, replacement, flags: 'g', target, minDepth, maxDepth: null, enabled: true,
})
const load = () => inspectChat(page, sessionId)
const command = (value: ChatCommand) => page.evaluate((value) => window.chatsupiChat.command(value), value)
const idle = async () => { await expect.poll(async () => (await load()).active.length).toBe(0) }
async function send(text = '继续') {
  const session = (await load()).session!
  const result = await command({ type: 'send', sessionId, version: session.version, text })
  if (result.kind !== 'run') throw new Error('没有运行')
  return result.id
}
async function editRules(update: (rules: RegexRule[]) => RegexRule[]) {
  const state = await load(), entity = state.entities.find((item) => item.id === state.session!.entityId)!
  const instance = entity.instances.find((item) => item.instanceId === instanceId)!
  instance.config.rules = update(instance.config.rules as RegexRule[])
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSession(page, '正则会话')
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'chatsupi-regex-')); requests = []; hold = false; release = undefined
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const event = (text: string, finish: string | null = null) => `data: ${JSON.stringify({ id: 'regex', object: 'chat.completion.chunk', model: 'test-model', choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] })}\n\n`
    if (hold) {
      response.write(event('<content>极其流式'))
      await new Promise<void>((done) => { release = done; response.once('close', done) })
      if (!response.destroyed) response.end(event('正文</content><summary>隐藏摘要</summary>', 'stop') + 'data: [DONE]\n\n')
    } else response.end(event(answer(requests.length), 'stop') + 'data: [DONE]\n\n')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('没有端口')
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [resolve('apps/desktop')], env }); page = await app.firstWindow()
  await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
  await configureModel(page, { provider: { kind: 'openai-compatible', modelId: 'test-model', baseUrl: `http://127.0.0.1:${address.port}/v1`, authMode: 'none' }, maxTokens: 1024, temperature: null })
  const created = await command({ type: 'entity.create', name: '正则实体', presetId: 'assistant' })
  if (created.kind !== 'entity') throw new Error('没有实体')
  const state = await page.evaluate(() => window.chatsupiChat.load(null)), entity = state.entities.find((item) => item.id === created.id)!
  const descriptor = state.modules.find((item) => item.moduleId === 'regex-processing')!
  instanceId = randomUUID()
  entity.instances.push({ instanceId, moduleId: descriptor.moduleId, configVersion: 1, name: descriptor.name, enabled: true, config: { rules: [
    rule('删副词', '极其', '', 'both'), rule('隐藏摘要', '<summary>[\\s\\S]*?</summary>', '', 'display'),
    rule('正文提取', '^[\\s\\S]*<content>([\\s\\S]*?)</content>[\\s\\S]*$', '$1', 'display'),
    rule('旧消息只发送摘要', '^[\\s\\S]*<summary>([\\s\\S]*?)</summary>[\\s\\S]*$', '摘要：$1', 'context', 3),
  ] } })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  const session = await command({ type: 'session.create', entityId: entity.id, title: '正则会话' })
  if (session.kind !== 'session') throw new Error('没有会话')
  sessionId = session.id
  await page.reload(); await openSession(page, '正则会话')
})
test.afterEach(async () => {
  release?.(); await app.close(); server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done()))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('已有会话纳入新装配的正则模块，无需选择注入位置', async () => {
  const before = await load(), entity = before.entities.find((item) => item.id === before.session!.entityId)!
  const descriptor = before.modules.find((item) => item.moduleId === 'regex-processing')!
  const laterId = randomUUID()
  entity.instances.push({ instanceId: laterId, moduleId: descriptor.moduleId, configVersion: descriptor.configVersion, name: '后来添加的正则', enabled: true, config: descriptor.defaultConfig })
  await command({ type: 'entity.save', ...entity, confirmedRemovedIds: [], confirmedSessionIds: [] })
  await page.reload(); await openSession(page, '正则会话')
  await page.getByRole('button', { name: '上下文', exact: true }).click()
  await page.getByText('模块参与', { exact: true }).click()
  const row = page.getByTestId('session-instance').filter({ hasText: '后来添加的正则' })
  await row.getByRole('button', { name: '未纳入 · 纳入当前会话' }).click()
  await expect(row.getByRole('combobox')).toBeVisible()
  await expect(page.getByRole('dialog', { name: '纳入模块 · 后来添加的正则' })).toHaveCount(0)
  const after = (await load()).session!
  expect(after.context.includedInstances).toContain(laterId)
  expect(after.context.entries).toEqual(before.session!.context.entries)
})

test('正文优先只需展开一次即可阅读正则原文', async () => {
  const { session } = await load()
  await command({ type: 'session.settings', sessionId, version: session!.version, settings: { ...session!.settings, replyDisplayMode: 'body-first' } })
  await send(); await idle()
  const row = page.getByTestId('chat-message').last()
  await expect(row.locator('.regex-reply .markdown-body')).toHaveText('正文 1')
  await expect(row.getByRole('button', { name: /本轮详情/ })).toHaveCount(0)
  await row.getByRole('button', { name: '正则处理 · 查看原文' }).press('Enter')
  await expect(row.locator('.regex-original')).toHaveText(answer(1))
})

test('显示、发送和深度规则独立生效，原文与旧快照不变，停用可恢复', async () => {
  const runId = await send('极其用户消息'); await idle()
  const first = await load(), message = first.session!.messages.at(-1)!
  expect(message.text).toBe(answer(1))
  expect(first.runs[0].text).toBe(answer(1)); expect(first.runSteps[0].text).toBe(answer(1))
  const card = page.locator(`[data-message-id="${message.id}"]`)
  await expect(card.locator('.regex-reply .markdown-body')).toHaveText('正文 1')
  await expect(card.locator('.regex-original')).not.toBeVisible()
  await card.getByText('正则处理 · 查看原文', { exact: true }).click()
  await expect(card.locator('.regex-original')).toHaveText(answer(1))
  expect(requests[0].messages.at(-1)?.content).toBe('极其用户消息')
  const snapshot = first.runs[0].requests[0].payloadJson
  await send(); await idle()
  expect(requests[1].messages.find((item) => item.role === 'assistant')?.content).toBe(answer(1).replace('极其', ''))
  await send(); await idle()
  expect(requests[2].messages.filter((item) => item.role === 'assistant')[0].content).toBe('摘要：摘要1')
  const current = await load()
  expect(current.session!.messages.find((item) => item.id === message.id)?.text).toBe(answer(1))
  expect(current.runs.find((run) => run.id === runId)!.requests[0].payloadJson).toBe(snapshot)
  await command({ type: 'module.state', sessionId, version: current.session!.version, instanceId, state: 'disabled' })
  await send(); await idle()
  expect(requests[3].messages.filter((item) => item.role === 'assistant')[0].content).toBe(answer(1))
})

test('流式按累计正文重新处理，跨碎片捕获不会丢失，最终仍保存原文', async () => {
  hold = true
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect.poll(async () => (await load()).active[0]?.text).toBe('<content>极其流式')
  await expect(page.getByTestId('streaming-message').locator('.regex-reply .markdown-body')).toContainText('流式')
  release?.(); await idle()
  const message = (await load()).session!.messages.at(-1)!
  expect(message.text).toBe('<content>极其流式正文</content><summary>隐藏摘要</summary>')
  await expect(page.locator(`[data-message-id="${message.id}"] .regex-reply .markdown-body`)).toHaveText('流式正文')
})

test('续写按合并后的原文处理，版本切换和手工编辑不改写运行记录', async () => {
  const firstRun = await send(); await idle()
  const first = await load(), messageId = first.session!.messages.at(-1)!.id
  await command({ type: 'continue', sessionId, version: first.session!.version, messageId }); await idle()
  const extended = await load(), combined = answer(1) + answer(2)
  expect(extended.session!.messages.at(-1)?.text).toBe(combined)
  expect(extended.runs[0].text).toBe(combined)
  await command({ type: 'message.version', sessionId, version: extended.session!.version, messageId, runId: firstRun })
  await page.reload(); await openSession(page, '正则会话')
  await expect(page.locator(`[data-message-id="${messageId}"] .regex-reply .markdown-body`)).toHaveText('正文 1')
  const current = (await load()).session!
  await command({ type: 'message.save', sessionId, version: current.version, messageId, text: '<content>她说：“极其期待。”</content><summary>编辑摘要</summary>', role: 'assistant', enabled: true })
  await page.reload(); await openSession(page, '正则会话')
  const card = page.locator(`[data-message-id="${messageId}"]`)
  const body = card.locator('.regex-reply .markdown-body')
  await expect(body).toHaveText('她说：“期待。”')
  await expect(body.locator('.dialogue-text')).toHaveCSS('font-family', /^"ChatsuPi WenKai",/)
  const typography = await body.evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).lineHeight])
  await card.getByRole('button', { name: '编辑', exact: true }).click()
  const editor = card.locator('.inline-message-textarea')
  await expect(editor).toHaveCSS('font-size', typography[0])
  await expect(editor).toHaveCSS('line-height', typography[1])
  expect((await load()).runs.find((run) => run.id === firstRun)?.text).toBe(answer(1))
})

test('当前流式显示使用冻结规则，运行结束后的聊天使用当前规则', async () => {
  hold = true
  await page.getByRole('button', { name: '生成回复', exact: true }).click()
  await expect.poll(async () => (await load()).active[0]?.text).toContain('极其流式')
  await editRules((rules) => rules.map((rule, index) => index === 0 ? { ...rule, replacement: '新' } : rule))
  const live = page.getByTestId('streaming-message').locator('.regex-reply .markdown-body')
  await expect(live).toContainText('流式')
  await expect(live).not.toContainText('新')
  release?.(); await idle()
  const state = await load(), message = state.session!.messages.at(-1)!
  await expect(page.locator(`[data-message-id="${message.id}"] .regex-reply .markdown-body`)).toHaveText('新流式正文')
  const frozen = JSON.parse(state.runs[0].inputJson)
  expect(frozen.entity.instances.find((item: { instanceId: string }) => item.instanceId === instanceId).config.rules[0].replacement).toBe('')
})

test('可从通用表单编辑排序并测试捕获组，测试不写入会话', async () => {
  await openEntityModules(page, '正则实体')
  await page.getByRole('button', { name: '配置正则处理', exact: true }).click()
  await page.getByRole('button', { name: '添加规则', exact: true }).click()
  const row = page.getByRole('region', { name: '规则 #5', exact: true })
  await row.getByRole('textbox', { name: '规则名称', exact: true }).fill('组替换')
  await row.getByRole('textbox', { name: '表达式', exact: true }).fill('(甲)(乙)')
  await row.getByRole('textbox', { name: '替换文本', exact: true }).fill('$2$1')
  await row.getByRole('checkbox', { name: '启用规则', exact: true }).check()
  await row.getByRole('button', { name: '上移规则 #5', exact: true }).click()
  await page.getByText('测试规则 · 处理前后预览', { exact: true }).click()
  await page.getByRole('textbox', { name: '测试原文', exact: true }).fill('甲乙')
  await page.getByRole('button', { name: '测试规则', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '处理后文本', exact: true })).toHaveValue('乙甲')
  expect((await load()).session!.messages).toEqual([]); expect(requests).toHaveLength(0)
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  const state = await load(), instance = state.entities.find((item) => item.id === state.session!.entityId)!.instances.find((item) => item.instanceId === instanceId)!
  expect((instance.config.rules as RegexRule[])[3].name).toBe('组替换')
})

test('百条正则按原序号筛选，收起不丢草稿，测试仍应用完整处理链', async () => {
  await editRules(rules => [...rules, ...Array.from({ length: 94 }, (_, i) => rule(`批量 ${i}`, `匹配${i}`, '无', 'context')),
    { ...rule('错误样例', '[', '', 'both'), enabled: false }, rule('改写正文', '正文', '完成', 'display')])
  await openEntityModules(page, '正则实体')
  await page.getByRole('button', { name: '配置正则处理' }).click()
  const list = page.getByRole('region', { name: '正则规则', exact: true })
  const row = (n: number) => list.getByRole('region', { name: `规则 #${n}`, exact: true })
  const search = list.getByRole('searchbox')
  await expect(list.getByLabel('表达式', { exact: true })).toHaveCount(0)
  await expect(list.getByRole('button', { name: '添加规则' })).toBeDisabled()
  await expect(row(99)).toContainText('表达式或标志无效')
  await captureWindow(app, test.info().outputPath('regex-list.png'))
  await row(100).getByRole('button', { name: '规则操作' }).press('Enter')
  await expect(list.getByRole('button', { name: '复制规则' })).toBeDisabled()
  await list.getByRole('button', { name: '删除规则' }).press('Escape')
  await list.getByRole('combobox', { name: '筛选作用范围' }).selectOption('display')
  await search.fill('完成')
  await expect(row(100)).toBeVisible()
  await expect(row(3)).toHaveCount(0)
  await expect(list.getByRole('button', { name: /上移规则/ })).toHaveCount(0)
  await row(100).getByRole('button', { name: /编辑规则/ }).press('Enter')
  await row(100).getByLabel('替换文本').fill('已改')
  await expect(row(100).getByLabel('替换文本')).toBeFocused()
  await row(100).getByRole('button', { name: /编辑规则/ }).press('Enter')
  await expect(row(100)).toHaveCount(0)
  await search.fill('已改')
  await expect(row(100)).toContainText('正文 → 已改')
  await page.getByText('测试规则 · 处理前后预览', { exact: true }).click()
  await page.getByLabel('测试原文').fill('<content>极其正文</content>')
  await page.getByRole('button', { name: '测试规则', exact: true }).click()
  await expect(page.getByLabel('处理后文本')).toHaveValue('已改')
  await list.getByRole('button', { name: '清除筛选' }).click()
  await list.getByRole('button', { name: '异常 1' }).click()
  await row(99).getByRole('button', { name: '规则操作' }).click()
  await list.getByRole('button', { name: '删除规则' }).click()
  await list.getByRole('button', { name: '清除筛选' }).click()
  await search.fill('正文')
  await row(99).getByRole('button', { name: '规则操作' }).click()
  await list.getByRole('button', { name: '复制规则' }).click()
  await expect(row(100).getByLabel('规则名称')).toBeFocused()
  await expect(row(100).getByLabel('启用规则')).not.toBeChecked()
  await page.setViewportSize({ width: 480, height: 720 })
  await row(100).getByLabel('替换文本').fill('仅副本')
  await expect(row(100).getByLabel('替换文本')).toBeInViewport()
  expect(await list.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true)
  await captureWindow(app, test.info().outputPath('regex-edit.png'))
  await page.getByRole('button', { name: '保存实体', exact: true }).click()
  await expect(page.getByRole('button', { name: '保存实体', exact: true })).toHaveCount(0)
  const saved = (await load()).currentEntity!.instances.find(i => i.instanceId === instanceId)!.config.rules as RegexRule[]
  expect(saved.slice(-2).map(r => [r.replacement, r.enabled])).toEqual([['已改', true], ['仅副本', false]])
  expect(new Set(saved.map(r => r.id)).size).toBe(100)
})

test('错误规则显示原文和错误，发送规则错误会阻止请求而不改写记录', async () => {
  await send(); await idle()
  await editRules((rules) => rules.map((rule, index) => index === 0 ? { ...rule, pattern: '[' } : rule))
  const message = (await load()).session!.messages.at(-1)!
  const card = page.locator(`[data-message-id="${message.id}"]`)
  await expect(card.getByRole('alert')).toContainText('正则未生效')
  await expect(card.locator('.regex-reply .markdown-body')).toContainText('极其正文 1')
  const before = await load()
  await expect(send()).rejects.toThrow('正则')
  expect(requests).toHaveLength(1)
  expect((await load()).session).toEqual(before.session)
})

test('IPC 按设置限时执行正则，关闭超时后仍可手动停止', async () => {
  const { global } = await load()
  await command({ type: 'global.save', config: { ...global, operationTimeouts: { regex: 35 } } })
  const result = await page.evaluate(async (rule) => window.chatsupiChat.processRegex({ rules: [{ ...rule, origin: '测试' }], scope: 'display', items: [{ id: 'test', text: 'a'.repeat(20000) + '!', depth: 0 }] }), rule('慢规则', '(a+)+$', '', 'display'))
  expect(result[0].error).toContain('超时（35 毫秒）')
  const { global: saved } = await load()
  await command({ type: 'global.save', config: { ...saved, operationTimeouts: {} } })
  const stopped = await page.evaluate(async (rule) => {
    const pending = window.chatsupiChat.processRegex({ rules: [{ ...rule, origin: '测试' }], scope: 'display', items: [{ id: 'test', text: 'a'.repeat(20000) + '!', depth: 0 }] })
    await window.chatsupiChat.load(null)
    await window.chatsupiChat.stopRegexProcessing()
    return pending
  }, rule('慢规则', '(a+)+$', '', 'display'))
  expect(stopped[0].error).toContain('已停止')
  expect((await load()).session!.id).toBe(sessionId)
})
