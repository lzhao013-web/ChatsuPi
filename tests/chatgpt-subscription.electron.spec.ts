import { inspectChat } from './fixtures/inspect-chat'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { captureWindow } from './fixtures/capture-window'

interface MockOpenAI {
  loginUrls: string[]
  grants: string[]
  useLocalProxy: boolean
  routes: { proxy: boolean; redirect?: RequestRedirect }[]
  requests: { bearer: string | null; body: Record<string, unknown> }[]
}

async function mockOpenAI(app: ElectronApplication, failure?: 'network' | 'http' | 'scope' | 'invalid') {
  await app.evaluate(({ app, shell }, failure) => {
    const mock: MockOpenAI = { loginUrls: [], grants: [], requests: [], useLocalProxy: false, routes: [] }
    const transport = globalThis.fetch
    Object.assign(app, { chatGptTest: mock })
    shell.openExternal = async (url) => { mock.loginUrls.push(url) }
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      const proxy = !!init && 'dispatcher' in init && !!init.dispatcher
      mock.routes.push({ proxy, redirect: init?.redirect })
      // 只允许带代理的请求建立本机 CONNECT，直连始终由测试响应。
      if (mock.useLocalProxy && proxy) return transport(input, init)
      if (url === 'https://auth.openai.com/api/accounts/oauth/token') {
        const params = new URLSearchParams(String(init?.body))
        const grant = params.get('grant_type')
        if (params.get('client_id') !== 'synthetic-issued-client') throw new Error('缺少授权分配的客户端 ID')
        if (grant === 'authorization_code' && (params.get('code') !== 'synthetic-code' || !params.has('code_verifier'))) throw new Error('授权参数不完整')
        if (grant === 'refresh_token' && params.get('refresh_token') !== 'synthetic-refresh-secret') throw new Error('未使用已保存的刷新凭据')
        if (grant !== 'authorization_code' && grant !== 'refresh_token') throw new Error('不支持的授权方式')
        mock.grants.push(grant)
        if (failure === 'network') throw new TypeError('fetch failed', { cause: Object.assign(new Error('synthetic-secret'), { code: 'ECONNRESET' }) })
        if (failure === 'http') return Response.json({ error: 'synthetic-secret' }, { status: 403 })
        if (failure === 'invalid') return new Response('synthetic-secret')
        return Response.json({ access_token: `synthetic-${grant}-access`, refresh_token: grant === 'authorization_code' ? 'synthetic-refresh-secret' : 'synthetic-rotated-secret',
          expires_in: grant === 'authorization_code' ? 240 : 3600, scope: failure === 'scope' ? 'openid' : 'chatgpt.tokens.use.direct', id_token: 'synthetic-id' })
      }
      if (url !== 'https://api.openai.com/v1/responses') throw new Error('测试未允许此网络地址')
      mock.requests.push({ bearer: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) })
      const usage = { input_tokens: 1500, output_tokens: 10, total_tokens: 1510, input_tokens_details: { cached_tokens: mock.requests.length > 2 ? 1024 : 0 } }
      const item = { type: 'message', id: 'msg_reply', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '订阅连接已收到你的消息', annotations: [] }] }
      const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
      return new Response(event('response.created', { response: { id: 'resp_test' } })
        + event('response.output_item.added', { output_index: 0, item })
        + event('response.output_text.delta', { output_index: 0, delta: '订阅连接已收到' })
        + event('response.output_item.done', { output_index: 0, item })
        + event('response.completed', { response: { id: 'resp_test', status: 'completed', output: [item], usage } }),
      { headers: { 'content-type': 'text/event-stream' } })
    }
  }, failure)
}
const traffic = (app: ElectronApplication) => app.evaluate(({ app }) => (app as typeof app & { chatGptTest: MockOpenAI }).chatGptTest)

function launchSubscription(profile: string) {
  const env: Record<string, string> = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1', OPENAI_API_KEY: 'sk-synthetic-ambient', PI_CACHE_RETENTION: 'long' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.PI_OAUTH_CALLBACK_HOST
  const executablePath = process.env.CHATSUPI_PACKAGED_EXE
  return electron.launch({ executablePath, args: executablePath ? [] : [resolve('apps/desktop')], cwd: executablePath ? profile : process.cwd(), env })
}

async function addSubscription(page: Page) {
  await page.getByRole('button', { name: '全局设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '全局设置', exact: true })
  await settings.getByRole('button', { name: 'ChatGPT 订阅', exact: true }).click()
  await settings.getByLabel('连接名称').fill('我的订阅')
  await expect(settings.getByLabel('接入方式')).toHaveValue('chatgpt-subscription')
  await expect(settings.getByLabel('API Key', { exact: true })).toHaveCount(0)
  const login = settings.getByRole('button', { name: '登录 ChatGPT', exact: true })
  await expect(login).toBeDisabled()
  await settings.getByRole('button', { name: '保存并继续' }).click()
  await expect(login).toBeEnabled()
  return { settings, login }
}

async function authorize(loginUrl: string) {
  const auth = new URL(loginUrl)
  const callback = new URL(auth.searchParams.get('redirect_uri')!)
  expect(callback.origin).toBe('http://127.0.0.1:1455')
  callback.search = new URLSearchParams({ code: 'synthetic-code', client_id: 'synthetic-issued-client', state: auth.searchParams.get('state')! }).toString()
  const response = await fetch(callback)
  expect(await response.text()).toContain('Authentication successful')
}

test('ChatGPT 订阅：浏览器回调成功后区分令牌错误，不显示敏感信息或保存凭据', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-chatgpt-'))
  let app: ElectronApplication | undefined
  try {
    app = await launchSubscription(profile)
    const page = await app.firstWindow()
    const { settings, login } = await addSubscription(page)
    const connection = (await inspectChat(page, null)).global.connections.find(item => item.kind === 'chatgpt-subscription')!
    for (const [failure, expected] of [['network', 'ECONNRESET'], ['http', 'HTTP 403'], ['scope', '未授予'], ['invalid', '令牌响应无效']] as const) {
      await mockOpenAI(app, failure)
      await login.click()
      await expect.poll(async () => (await traffic(app!)).loginUrls.length).toBe(1)
      await authorize((await traffic(app)).loginUrls[0])
      const alert = settings.getByRole('alert')
      await expect(alert).toBeVisible()
      const message = await alert.innerText()
      expect.soft(message, failure).toContain(expected)
      expect(message).not.toContain('synthetic')
      expect((await inspectChat(page, null)).connectionCredentials[connection.id]).toBe(false)
    }
  } finally {
    await app?.close().catch(() => {})
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('ChatGPT 订阅：换取令牌、刷新和生成共用连接代理，代理拒绝时不回退直连', async () => {
  const targets: string[] = []
  const proxy = createServer()
  proxy.on('connect', (request, socket) => {
    targets.push(request.url!)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-chatgpt-'))
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>((done) => proxy.listen(0, '127.0.0.1', done))
    const address = proxy.address(); if (!address || typeof address === 'string') throw new Error('代理测试没有端口')
    app = await launchSubscription(profile)
    const page = await app.firstWindow()
    const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
    await mockOpenAI(app)
    const useLocalProxy = (enabled: boolean) => app!.evaluate(({ app }, value) => {
      (app as typeof app & { chatGptTest: MockOpenAI }).chatGptTest.useLocalProxy = value
    }, enabled)
    const { settings, login } = await addSubscription(page)
    await settings.getByText('高级连接设置', { exact: true }).click()
    await settings.getByLabel('请求代理', { exact: true }).fill(`http://127.0.0.1:${address.port}`)
    await expect(login).toBeDisabled()
    await settings.getByRole('button', { name: '保存并继续' }).click()
    await expect(login).toBeEnabled()
    await expect(settings.getByRole('button', { name: '查看内置模型' })).toBeEnabled()
    await useLocalProxy(true)
    await login.click()
    await expect.poll(async () => (await traffic(app!)).loginUrls.length).toBe(1)
    await authorize((await traffic(app)).loginUrls[0])
    await expect(settings.getByRole('alert')).toContainText('请求代理')
    expect(targets).toEqual(['auth.openai.com:443'])
    expect((await traffic(app)).grants).toEqual([])

    await useLocalProxy(false)
    await login.click()
    await expect.poll(async () => (await traffic(app!)).loginUrls.length).toBe(2)
    await authorize((await traffic(app)).loginUrls[1])
    await expect(settings.getByText('ChatGPT 已连接', { exact: true })).toBeVisible()
    const config = (await inspectChat(page, null)).global
    const connection = config.connections.find(item => item.kind === 'chatgpt-subscription')!
    const modelProfileId = crypto.randomUUID()
    config.chatPreferences.autoSessionTitle = false
    config.models.push({ id: modelProfileId, connectionId: connection.id, name: '订阅模型', modelId: 'gpt-5.5', maxTokens: null, temperature: null })
    await command({ type: 'global.save', config })
    const session = await command({ type: 'entity.start', modelProfileId, userPersonaId: null, name: '代理测试', preset: null })
    if (session.kind !== 'session') throw new Error('未创建测试会话')
    const send = async (status: 'failed' | 'succeeded') => {
      const run = await command({ type: 'send', sessionId: session.id, version: (await inspectChat(page, session.id)).session!.version, text: '测试代理' })
      if (run.kind !== 'run') throw new Error('未开始请求')
      await expect.poll(async () => (await inspectChat(page, session.id)).runs.find(item => item.id === run.id)?.status).toBe(status)
    }
    let stderr = ''
    app.process().stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    await useLocalProxy(true)
    await send('failed')
    expect(targets).toEqual(['auth.openai.com:443', 'auth.openai.com:443'])
    expect((await traffic(app)).requests).toEqual([])
    await expect.poll(() => stderr).toContain('刷新 ChatGPT 凭据时网络连接失败')
    expect(stderr).toContain('"network":"proxy"')
    expect(stderr).not.toContain('synthetic')

    await useLocalProxy(false)
    await send('succeeded')
    await useLocalProxy(true)
    await send('failed')
    expect(targets).toEqual(['auth.openai.com:443', 'auth.openai.com:443', 'api.openai.com:443'])
    const sent = await traffic(app)
    expect(sent.grants).toEqual(['authorization_code', 'refresh_token'])
    expect(sent.requests).toHaveLength(1)
    expect(sent.routes.every(route => route.proxy && route.redirect === 'error')).toBe(true)
  } finally {
    await app?.close().catch(() => {})
    proxy.closeAllConnections()
    await new Promise<void>((done) => proxy.close(() => done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('ChatGPT 订阅：设置、取消、回调、重启后刷新并聊天，以及本机断开', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-chatgpt-'))
  let app: ElectronApplication | undefined
  try {
    app = await launchSubscription(profile)
    let page = await app.firstWindow()
    const command = (input: ChatCommand) => page.evaluate((input) => window.chatsupiChat.command(input), input)
    const load = (id: string | null = null) => inspectChat(page, id)
    await mockOpenAI(app)
    const { settings, login } = await addSubscription(page)
    await captureWindow(app, test.info().outputPath('chatgpt-subscription-settings.png'))
    const config = (await load()).global
    const connection = config.connections.find((item) => item.kind === 'chatgpt-subscription')!
    await expect(command({ type: 'connection.key', connectionId: connection.id, key: 'sk-synthetic' })).rejects.toThrow('不接受 API Key')
    await expect(command({ type: 'connection.chatgpt', connectionId: crypto.randomUUID(), action: 'login' })).rejects.toThrow('请先保存 ChatGPT 订阅连接')
    await settings.getByRole('button', { name: '查看内置模型' }).click()
    await settings.getByRole('searchbox', { name: '筛选可用模型' }).fill('gpt-5.5')
    await settings.getByRole('checkbox', { name: 'GPT-5.5 gpt-5.5', exact: true }).check()
    await settings.getByRole('button', { name: '添加所选模型 (1)' }).click()
    const profileRow = settings.getByRole('region', { name: '模型配置 GPT-5.5', exact: true })
    await expect(profileRow).toContainText('服务端决定输出')
    await profileRow.getByRole('button', { expanded: false }).click()
    await expect(profileRow.getByText('输出上限与 Temperature 由服务端决定')).toBeVisible()
    await settings.getByRole('button', { name: '保存并继续' }).click()
    await expect.poll(async () => (await load()).global.models.find((item) => item.connectionId === connection.id)?.maxTokens).toBe(null)

    await login.click()
    const approval = page.getByRole('dialog', { name: '登录 ChatGPT', exact: true })
    await expect(approval.getByText('请在系统浏览器中完成授权。', { exact: false })).toBeVisible()
    await captureWindow(app, test.info().outputPath('chatgpt-subscription-login.png'))
    await expect.poll(async () => (await traffic(app!)).loginUrls.length).toBe(1)
    await approval.getByRole('button', { name: '取消登录', exact: true }).click()
    await expect(settings.getByRole('alert')).toContainText('已取消 ChatGPT 登录')
    expect((await load()).connectionCredentials[connection.id]).toBe(false)

    await login.click()
    await expect.poll(async () => (await traffic(app!)).loginUrls.length).toBe(2)
    const [first, second] = (await traffic(app)).loginUrls.map((url) => new URL(url))
    expect(second.origin).toBe('https://auth.openai.com')
    expect(second.searchParams.get('agent_name_hint')).toBe('ChatsuPi')
    expect(second.searchParams.get('ext_agent_host_id')).toBe(first.searchParams.get('ext_agent_host_id'))
    expect(second.searchParams.get('state')).not.toBe(first.searchParams.get('state'))
    const callback = new URL(second.searchParams.get('redirect_uri')!)
    expect(callback.hostname).toBe('127.0.0.1')
    callback.search = new URLSearchParams({ code: 'synthetic-code', client_id: 'synthetic-issued-client', state: first.searchParams.get('state')! }).toString()
    expect((await fetch(callback)).status).toBe(400)
    expect((await traffic(app)).grants).toEqual([])
    callback.searchParams.set('state', second.searchParams.get('state')!)
    expect((await fetch(callback)).ok).toBe(true)
    await expect(settings.getByText('ChatGPT 已连接', { exact: true })).toBeVisible()
    expect((await load()).connectionCredentials[connection.id]).toBe(true)
    expect((await traffic(app)).grants).toEqual(['authorization_code'])
    await app.close()
    expect((await readFile(join(profile, 'data', 'credentials', 'vault.sqlite'))).includes('synthetic-refresh-secret')).toBe(false)

    app = await launchSubscription(profile)
    page = await app.firstWindow()
    await mockOpenAI(app)
    const current = (await load()).global
    current.chatPreferences.autoSessionTitle = false
    await command({ type: 'global.save', config: current })
    expect((await load()).connectionCredentials[connection.id]).toBe(true)
    const modelProfileId = current.models.find((item) => item.connectionId === connection.id)!.id
    const session = await command({ type: 'entity.start', modelProfileId, userPersonaId: null, name: '订阅测试', preset: null })
    const other = await command({ type: 'entity.start', modelProfileId, userPersonaId: null, name: '并发订阅测试', preset: null })
    if (session.kind !== 'session' || other.kind !== 'session') throw new Error('未创建测试会话')
    const send = async (id: string) => command({ type: 'send', sessionId: id, version: (await load(id)).session!.version, text: '从订阅发送' })
    await Promise.all([send(session.id), send(other.id)])
    for (const id of [session.id, other.id]) {
      await expect.poll(async () => (await load(id)).session?.messages.at(-1)?.text).toBe('订阅连接已收到你的消息')
    }
    const sent = await traffic(app)
    expect(sent.grants).toEqual(['refresh_token'])
    expect(sent.routes.every(route => !route.proxy)).toBe(true)
    expect(sent.requests).toHaveLength(2)
    for (const request of sent.requests) expect(request).toMatchObject({ bearer: 'Bearer synthetic-refresh_token-access', body: { model: 'gpt-5.5', input: [{ role: 'user', content: [{ type: 'input_text', text: '从订阅发送' }] }] } })
    expect(sent.requests[0].body).not.toHaveProperty('max_output_tokens')
    expect(sent.requests[0].body).not.toHaveProperty('temperature')
    expect(sent.requests.map(({ body }) => body.prompt_cache_key)).toEqual(expect.arrayContaining([session.id, other.id]))
    const followUp = await send(session.id)
    if (followUp.kind !== 'run') throw new Error('未开始后续请求')
    await expect.poll(async () => (await load(session.id)).runs.find((run) => run.id === followUp.id)?.status).toBe('succeeded')
    expect((await load(session.id)).runSteps.find((step) => step.runId === followUp.id)?.usage)
      .toMatchObject({ input: 476, cacheRead: 1024, cacheReadReported: true })
    const messages = (await traffic(app)).requests
    expect(messages).toHaveLength(3)
    expect(messages[2].body.prompt_cache_key).toBe(session.id)
    for (const { body } of messages) {
      expect(body).not.toHaveProperty('prompt_cache_retention')
      expect(body).not.toHaveProperty('prompt_cache_options')
      expect(body).not.toHaveProperty('previous_response_id')
    }
    const history = await page.evaluate((sessionId) => window.chatsupiChat.history({ sessionId, before: null }), session.id)
    const snapshot = history.runs[0].requests[0]
    expect(snapshot.payloadJson).toContain('从订阅发送')
    expect(JSON.parse(snapshot.payloadJson)).toHaveProperty('prompt_cache_key', session.id)
    expect(snapshot.sources?.find((source) => source.kind === 'history')?.locations[0]?.path).toEqual(['input', 0, 'content', 0, 'text'])
    expect(JSON.stringify(history)).not.toContain('synthetic-refresh_token-access')

    await command({ type: 'connection.chatgpt', connectionId: connection.id, action: 'disconnect' })
    expect((await load(session.id)).hasCredential).toBe(false)
    await expect(send(session.id)).rejects.toThrow('请先在全局模型配置中登录 ChatGPT')
    expect((await traffic(app)).requests).toHaveLength(3)
  } finally {
    await app?.close().catch(() => {})
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
