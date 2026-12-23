import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { captureWindow } from './fixtures/capture-window'
import { openEntityModules } from './fixtures/entity-actions'
import { openSession } from './fixtures/session-navigation'

function audio(period = 50) {
  const samples = 22_050, wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(44_100, 24); wav.writeUInt32LE(88_200, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin(i * Math.PI / period) * 1000), 44 + i * 2)
  return wav
}

test('模型获授权后合成语音，本轮与后续回复均可投递同一音频', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-speech-tool-'))
  const spoken: unknown[] = [], wav = audio()
  let phase: 'synthesize' | 'place' | 'reuse' | 'reply' = 'synthesize'
  let resourceId: string | undefined
  let failSpeech = false, speechResult = '', answer = '广播流程结束。'
  let waitForVoice: Promise<void> | undefined, waitForAnswer: Promise<void> | undefined
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const request = JSON.parse(Buffer.concat(chunks).toString())
    if (req.url === '/tts/audio/speech') {
      spoken.push(request)
      if (waitForVoice) await waitForVoice
      if (request.input === '失去连接。') { res.destroy(); return }
      if (failSpeech) {
        res.writeHead(422, { 'content-type': 'application/json' }).end(JSON.stringify({ detail: { message: '该音色不支持中文', input: 'private-input' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav)
      return
    }
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return }
    const call = (id: string, name: string, args: object) => ({ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
    let toolCall: ReturnType<typeof call> | undefined
    if (phase === 'synthesize') {
      phase = 'place'
      toolCall = call('speak', 'generate_speech', { text: '列车即将进站。' })
    } else if (phase === 'reuse') {
      phase = 'reply'
      toolCall = call('repeat', 'update_panel', { placements: [{ slot: 'announcement', resourceId }] })
    } else if (phase === 'place') {
      phase = 'reply'
      speechResult = (request.messages as { role: string; content: string; tool_call_id?: string }[])
        .findLast(m => m.role === 'tool' && m.tool_call_id === 'speak')?.content ?? ''
      const note = speechResult.indexOf('[{"id":')
      if (note >= 0) {
        const [resource] = JSON.parse(speechResult.slice(note)) as { id: string; type: string }[]
        resourceId = resource.type === 'audio' ? resource.id : undefined
        toolCall = call('deliver', 'update_panel', { placements: [{ slot: 'announcement', resourceId }] })
      }
    }
    if (waitForAnswer) await waitForAnswer
    const delta = { role: 'assistant', ...(toolCall ? { tool_calls: [toolCall] } : { content: answer }) }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
      .end(`data: ${JSON.stringify({ id: 'speech-tool', choices: [{ index: 0, delta, finish_reason: toolCall ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试端口无效')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const env = { ...process.env, NO_PROXY: '127.0.0.1', CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' } as NodeJS.ProcessEnv
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [resolve('apps/desktop')], env: Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined)) })
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    const command = (c: ChatCommand) => page.evaluate(c => window.chatsupiChat.command(c), c)
    const load = (id: string | null) => page.evaluate(id => window.chatsupiChat.load(id), id)
    await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `${baseUrl}/v1`, modelId: 'chat', authMode: 'none' }, maxTokens: 512, temperature: null })
    const { global, modules } = await load(null), voiceId = randomUUID(), styleId = randomUUID(), panelId = randomUUID(), serviceUrl = `${baseUrl}/tts`
    const presetId = randomUUID(), defaultSpeechPresetId = randomUUID()
    await command({ type: 'global.save', config: { ...global, chatPreferences: { ...global.chatPreferences, autoSessionTitle: false },
      defaultSpeechPresetId, speechPresets: [
        { id: defaultSpeechPresetId, name: '旁白', provider: 'local', baseUrl: `${baseUrl}/other`, model: 'drama3' },
        { id: presetId, name: '车站', provider: 'compatible', baseUrl: serviceUrl, model: 'broadcast-tts' },
      ],
      voiceLibrary: [{ id: voiceId, name: '广播音色', note: '', transcript: '', reference: null, remote: { provider: 'compatible', baseUrl: serviceUrl, voiceId: 'announcer' } }],
      statusPanels: [{ id: randomUUID(), fields: [], styles: [{ id: styleId, name: '广播面板', html: '<panel-resources slot="announcement" type="audio" label="站内广播"></panel-resources>' }] }],
    } })
    const created = await command({ type: 'entity.create', name: '站务员', presetId: null })
    if (created.kind !== 'entity') throw new Error('未创建实体')
    const entity = (await load(null)).entities.find(({ id }) => id === created.id)!
    const instances = ['character-speech', 'status-panel'].map(moduleId => {
      const descriptor = modules.find(m => m.moduleId === moduleId)!
      return { moduleId, instanceId: moduleId === 'status-panel' ? panelId : randomUUID(), name: descriptor.name, configVersion: descriptor.configVersion,
        enabled: true, config: moduleId === 'status-panel' ? { styleId } : { ...descriptor.defaultConfig, presetId, voiceId } }
    })
    await command({ type: 'entity.save', ...entity, instances, confirmedRemovedIds: [], confirmedSessionIds: [] })
    const session = await command({ type: 'session.create', entityId: entity.id, title: '车站广播' })
    if (session.kind !== 'session') throw new Error('未创建会话')
    const sessionId = session.id, state = () => load(sessionId), version = async () => (await state()).session!.version
    const initial = (await state()).session!
    await command({ type: 'session.settings', sessionId, version: initial.version, settings: { ...initial.settings,
      speech: { instanceId: instances[0].instanceId, baseUrl: serviceUrl, provider: 'compatible', mode: 'generate' } } })
    answer = '「列车即将进站。」'
    await command({ type: 'session.create', entityId: entity.id, title: '下一班车' })
    await page.reload(); await openSession(page, '车站广播')
    const approval = page.getByRole('group', { name: '需要你授权执行：合成角色语音' })
    const send = async (text: string) => {
      phase = 'synthesize'
      await expect(page.getByRole('heading', { name: '车站广播', exact: true })).toBeVisible()
      await page.getByRole('textbox', { name: '输入消息' }).fill(text)
      await page.getByRole('button', { name: '发送', exact: true }).click()
      await expect(approval).toBeVisible()
    }
    await send('请先试一下广播。')
    expect(spoken).toHaveLength(0)
    await approval.getByRole('button', { name: '拒绝调用' }).click()
    await expect.poll(async () => (await state()).executions.at(-1)?.status).toBe('succeeded')
    expect(spoken).toHaveLength(0)
    expect((await state()).replyResources).toHaveLength(0)

    await send('请朗读列车即将进站，再把语音放到面板的站内广播。')
    await expect(approval).toContainText(serviceUrl)
    await approval.getByText('查看或修改本次提示词').click()
    const script = approval.getByLabel('待朗读台词')
    await expect(script).toHaveValue('列车即将进站。')
    await script.fill('一号站台，列车即将进站。')
    await approval.getByRole('button', { name: '允许这次调用' }).click()
    await expect.poll(async () => (await state()).executions.at(-1)?.status).toBe('succeeded')
    expect(spoken).toEqual([{ model: 'broadcast-tts', input: '一号站台，列车即将进站。', voice: 'announcer', response_format: 'wav' }])
    const after = await state(), reply = after.session!.messages.at(-1)!
    const [resource] = after.replyResources!
    expect(resource).toMatchObject({ id: expect.any(String), versionKey: reply.runId, messageId: reply.id, content: { kind: 'audio' }, placement: { instanceId: panelId, slot: 'announcement' } })
    expect(resourceId).toBe(resource.id)
    expect(after.inlineResourceIds).not.toContain(resource.id)
    expect(after.toolCalls.filter(c => c.runId === reply.runId).map(c => [c.name, c.status])).toEqual([['generate_speech', 'succeeded'], ['update_panel', 'succeeded']])
    const player = page.frameLocator('iframe[title="广播面板"]').locator('[data-resource-slot="announcement"] audio')
    await expect(player).toHaveCount(1)
    await player.evaluate((element: HTMLAudioElement) => element.load())
    await expect.poll(() => player.evaluate((element: HTMLAudioElement) => element.duration)).toBe(0.5)
    await expect(page.locator(`[data-message-id="${reply.id}"] audio`)).toHaveCount(0)

    await page.reload(); await openSession(page, '车站广播')
    await expect(player).toHaveCount(1)
    answer = '广播流程结束。'
    phase = 'reuse'
    await command({ type: 'send', sessionId, version: await version(), text: '再次投递上次的广播。' })
    await expect.poll(async () => (await state()).executions.at(-1)?.status).toBe('succeeded')
    expect((await state()).replyResources).toHaveLength(2)
    const reused = await state()
    expect(reused.replyResources).toContainEqual(resource)
    expect(reused.replyResources!.find(r => r.id !== resource.id)).toMatchObject({ content: resource.content, placement: resource.placement, versionKey: reused.executions.at(-1)!.id })
    expect(spoken).toHaveLength(1)
    await command({ type: 'module.state', sessionId, version: await version(), instanceId: panelId, state: 'disabled' })
    expect((await state()).inlineResourceIds).toContain(resource.id)
    await page.reload(); await openSession(page, '车站广播')
    await expect(player).toHaveCount(0)
    await expect(page.locator(`[data-message-id="${reply.id}"] audio`)).toHaveCount(1)

    failSpeech = true
    answer = '「列车即将进站。」'
    await send('再播报一次。')
    await approval.getByRole('button', { name: '允许这次调用' }).click()
    await expect.poll(async () => (await state()).executions.at(-1)?.status).toBe('succeeded')
    expect(speechResult).toMatch(/HTTP 422.*该音色不支持中文/)
    expect(speechResult).not.toContain('private-input')
    expect((await state()).replyResources).toHaveLength(2)
    expect(spoken).toHaveLength(2)
    expect(await page.evaluate(id => window.chatsupiSpeech.state(id), sessionId)).toEqual({ clips: [], jobs: [] })

    await test.step('自动配音迟到时保留原版结果，不在替换中播放，切回也不补播', async () => {
      const session = (await state()).session!
      await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings,
        speech: { instanceId: instances[0].instanceId, baseUrl: serviceUrl, provider: 'compatible', mode: 'play' } } })
      failSpeech = false
      answer = '站务员说：「末班车即将发车。」'
      let finishVoice!: () => void, finishAnswer!: () => void
      waitForVoice = new Promise(resolve => { finishVoice = resolve })
      const a = await command({ type: 'generate', sessionId, version: await version() })
      if (a.kind !== 'run') throw new Error('未开始原版生成')
      await expect.poll(() => spoken.at(-1)).toMatchObject({ model: 'broadcast-tts', voice: 'announcer', input: '末班车即将发车。' })
      const messageId = (await state()).session!.messages.at(-1)!.id
      const row = page.locator(`[data-message-id="${messageId}"]`), voice = row.locator('audio')
      await expect(row.getByText('正在合成语音…')).toBeVisible()
      await page.evaluate(() => {
        document.addEventListener('play', () => { document.body.dataset.played = 'yes' }, true)
      })
      answer = '车站已经关闭。'
      waitForAnswer = new Promise(resolve => { finishAnswer = resolve })
      await row.getByRole('button', { name: '重新生成', exact: true }).press('Enter')
      await expect(row.getByTestId('streaming-message')).toBeVisible()
      await expect(row.getByText('角色语音 · 其他回复版本')).toBeVisible()
      await expect(row.getByRole('button', { name: '取消生成语音' })).toBeEnabled()
      finishVoice()
      await expect(row.getByTestId('speech-attachment')).toHaveCount(0)
      const stored = (await state()).replyResources!.find(r => r.messageId === messageId && r.versionKey === a.id)!
      expect(stored.content.kind).toBe('audio')
      await expect(voice).toHaveCount(0)
      finishAnswer()
      await expect(row.getByText(answer)).toBeVisible()
      await expect(voice).toHaveCount(0)
      await row.getByRole('button', { name: '上一个回复版本' }).press('Enter')
      await expect(voice).toHaveAttribute('src', new RegExp(`${stored.content.value}\\.wav$`))
      await voice.evaluate((element: HTMLAudioElement) => element.load())
      await expect.poll(() => voice.evaluate((element: HTMLAudioElement) => element.duration)).toBe(0.5)
      expect(await page.evaluate(() => document.body.dataset.played)).toBeUndefined()
    })
    await test.step('配音期间在同一服务改选另一预设并重新开启自动播放，不播放旧预设的结果', async () => {
      answer = '她说：「先用原来的声音。」'
      let finish!: () => void
      waitForVoice = new Promise(resolve => { finish = resolve })
      await command({ type: 'generate', sessionId, version: await version() })
      await expect.poll(() => spoken.at(-1)).toMatchObject({ model: 'broadcast-tts', input: '先用原来的声音。' })
      const { global, currentEntity } = await state(), next = { id: randomUUID(), name: '通知', provider: 'compatible' as const, baseUrl: serviceUrl, model: 'another-tts' }
      await command({ type: 'global.save', config: { ...global, speechPresets: [...global.speechPresets!, next] } })
      const updated = currentEntity!.instances.map(i => i.moduleId === 'character-speech' ? { ...i, config: { ...i.config, presetId: next.id } } : i)
      await command({ type: 'entity.save', ...currentEntity!, instances: updated, confirmedRemovedIds: [], confirmedSessionIds: [] })
      const session = (await state()).session!
      await command({ type: 'session.settings', sessionId, version: session.version, settings: { ...session.settings, speech: { ...session.settings.speech!, presetId: next.id } } })
      finish()
      await expect(page.getByTestId('chat-message').filter({ hasText: answer }).getByLabel('播放角色语音')).toBeVisible()
      expect(await page.evaluate(() => document.body.dataset.played)).toBeUndefined()
    })
    await test.step('连续回复依次播放，手动播放不被后来完成的自动配音打断', async () => {
      await page.evaluate(() => {
        const events: string[] = []
        for (const type of ['play', 'ended']) document.addEventListener(type, e => {
          const row = (e.target as Element).closest('[data-message-id]')
          events.push(`${type}:${row?.getAttribute('data-message-id')}`)
          document.body.dataset.audioEvents = events.join(',')
        }, true)
      })
      const events = () => page.evaluate(() => document.body.dataset.audioEvents)
      async function generate(line: string) {
        answer = `站务员说：「${line}」`
        const run = await command({ type: 'generate', sessionId, version: await version() })
        if (run.kind !== 'run') throw new Error('未开始生成')
        await expect.poll(async () => (await state()).session!.messages.at(-1)!.runId).toBe(run.id)
        return (await state()).session!.messages.at(-1)!.id
      }
      let release!: () => void
      waitForVoice = new Promise(resolve => { release = resolve })
      const first = await generate('一号站台。'), second = await generate('二号站台。')
      release()
      await expect.poll(events).toBe(`play:${first},ended:${first},play:${second},ended:${second}`)
      const audio = page.locator(`[data-message-id="${first}"] audio`)
      await audio.evaluate(async (el: HTMLAudioElement) => { el.loop = true; await el.play() })
      const third = await generate('三号站台。')
      await expect(page.locator(`[data-message-id="${third}"] audio`)).toHaveCount(1)
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      expect(await audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(false)
      expect(await events()).not.toContain(third)
      await audio.evaluate((el: HTMLAudioElement) => el.pause())
      waitForVoice = new Promise(resolve => { release = resolve })
      const fourth = await generate('切换会话不补播。')
      await expect(page.locator(`[data-message-id="${fourth}"]`).getByText('正在合成语音…')).toBeVisible()
      await openSession(page, '下一班车')
      await expect(page.getByRole('heading', { name: '下一班车', exact: true })).toBeVisible()
      await openSession(page, '车站广播')
      await expect(page.getByRole('heading', { name: '车站广播', exact: true })).toBeVisible()
      release()
      await expect(page.locator(`[data-message-id="${fourth}"] audio`)).toHaveCount(1)
      expect(await events()).not.toContain(fourth)
    })
    await test.step('结果未知时保留收费提示，重试可临时补选音色，不修改实体', async () => {
      answer = '站务员说：「失去连接。」'
      const sent = await command({ type: 'generate', sessionId, version: await version() })
      if (sent.kind !== 'run') throw new Error('未发起配音')
      await expect.poll(async () => (await state()).session!.messages.at(-1)!.runId).toBe(sent.id)
      const lost = (await state()).session!.messages.at(-1)!.id
      const row = page.locator(`[data-message-id="${lost}"]`)
      await expect(row.getByRole('alert')).toContainText(/合成结果未知.*计费/)
      const current = (await state()).currentEntity!
      await command({ type: 'entity.save', ...current, confirmedRemovedIds: [], confirmedSessionIds: [], instances: current.instances.map(i =>
        i.moduleId === 'character-speech' ? { ...i, config: { ...i.config, voiceId: null } } : i) })
      await page.reload(); await openSession(page, '车站广播')
      await row.getByRole('button', { name: '修改后重试' }).click()
      const dialog = page.getByRole('dialog', { name: '生成语音', exact: true })
      await expect(dialog.getByText(/上次合成结果未知.*重复计费/)).toBeVisible()
      await expect(dialog.getByText('请为「站务员」选择音色。')).toBeVisible()
      const submit = dialog.getByRole('button', { name: '生成语音', exact: true })
      await expect(submit).toBeDisabled()
      await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
      await captureWindow(app, test.info().outputPath('retry-unknown.png'))
      await dialog.getByRole('combobox', { name: '本次音色' }).selectOption(voiceId)
      await dialog.getByLabel('待朗读的台词').fill('核实后重试。')
      await submit.press('Enter')
      await expect(row.locator('audio')).toHaveCount(1)
      expect(spoken.at(-1)).toMatchObject({ input: '核实后重试。', voice: 'announcer' })
      expect((await state()).currentEntity!.instances.find(i => i.moduleId === 'character-speech')!.config.voiceId).toBeNull()
    })
  } finally {
    await app.close()
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('角色语音导入参考音频，手动检查台词，自动生成和播放，按版本下载', async () => {
  test.setTimeout(75_000)
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-speech-'))
  const wav = audio(), spoken: {
    input: string; model: string; max_tokens: number; voice_ref: { type: string; data: string }; reference_text: string
    options?: { text_chunk_size: number; text_chunk_mode: string }
  }[] = []
  let reply = '她强忍笑意，说：【去车站。】 `“不读代码”`', failSpeech = false
  let direction = JSON.stringify([{ line: 1, before: '在车站见。', tag: '[带着笑意]' }])
  let directionStop: 'stop' | 'length' = 'stop'
  let hangDirection = false, hungDirectionFinished = false
  type ModelRequest = { model: string; messages: { role: string; content: string }[]; tools?: unknown[] }
  const directionCalls: ModelRequest[] = [], chatModels: string[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    if (req.url?.endsWith('/v1/audio/speech')) {
      const request = JSON.parse(Buffer.concat(chunks).toString()) as typeof spoken[number]
      spoken.push(request)
      if (failSpeech) { res.writeHead(503).end(); return }
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(request.input.includes('快走！') ? audio(65) : wav)
      return
    }
    if (req.url === '/v1/chat/completions') {
      const request = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest
      const isDirection = request.messages[0]?.content?.includes('你是配音导演')
      if (isDirection) directionCalls.push(request)
      else chatModels.push(request.model)
      if (isDirection && hangDirection) {
        res.once('close', () => { hungDirectionFinished = true })
        return
      }
      const delta = { role: 'assistant', content: isDirection ? direction : reply }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
        .end(`data: ${JSON.stringify({ id: 'voice-chat', choices: [{ index: 0, delta, finish_reason: isDirection ? directionStop : 'stop' }] })}\n\ndata: [DONE]\n\n`)
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试端口无效')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const env = { ...process.env, NO_PROXY: '127.0.0.1', CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' } as NodeJS.ProcessEnv
  delete env.ELECTRON_RUN_AS_NODE
  const launch = () => electron.launch({ args: [resolve('apps/desktop')], env: Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined)) })
  let app = await launch()
  try {
    let page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'ChatsuPi', exact: true })).toBeVisible()
    const load = (id: string | null = null) => page.evaluate((id) => window.chatsupiChat.load(id), id)
    const command = (c: ChatCommand) => page.evaluate((c) => window.chatsupiChat.command(c), c)
    const chatProfileId = await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `${baseUrl}/v1`, modelId: 'chat-model', authMode: 'none' }, maxTokens: 256, temperature: null })
    const { global, modules } = await load()
    const guideProfileId = randomUUID()
    const model = global.models.find(({ id }) => id === chatProfileId)!
    const guide = { ...model, id: guideProfileId, name: '导演模型', modelId: 'direction-model' }
    await command({ type: 'global.save', config: { ...global, models: [...global.models, guide], chatPreferences: { ...global.chatPreferences, autoSessionTitle: false } } })
    const created = await command({ type: 'entity.create', name: '配音角色', presetId: null })
    if (created.kind !== 'entity') throw new Error('未创建实体')
    const entity = (await load()).entities.find((item) => item.id === created.id)!
    const instances = ['character-speech', 'regex-processing', 'character'].map((moduleId) => {
      const descriptor = modules.find((item) => item.moduleId === moduleId)!
      const config = moduleId === 'character' ? { ...descriptor.defaultConfig, name: '车站向导', description: '帮旅客认路。', personality: '说话克制。', background: '熟悉夜车。' }
        : moduleId === 'regex-processing' ? { rules: [{ id: randomUUID(), name: '显示对白', enabled: true, pattern: '【([^】]+)】', flags: 'g', replacement: '“$1”', target: 'display', minDepth: null, maxDepth: null }] }
        : descriptor.defaultConfig
      return { instanceId: randomUUID(), configVersion: descriptor.configVersion, moduleId, name: descriptor.name, config, enabled: true }
    })
    await command({ type: 'entity.save', ...entity, instances, confirmedRemovedIds: [], confirmedSessionIds: [] })
    const createdSession = await command({ type: 'session.create', entityId: entity.id, title: '配音会话' })
    if (createdSession.kind !== 'session') throw new Error('未创建会话')
    const sessionId = createdSession.id
    const speech = () => page.evaluate((id) => window.chatsupiSpeech.state(id), sessionId)
    const version = async () => (await load(sessionId)).session!.version
    await page.reload()
    await openSession(page, '配音会话')
    await page.getByRole('button', { name: '全局设置', exact: true }).click()
    await page.getByRole('button', { name: '语音合成', exact: true }).click()
    await page.getByRole('button', { name: '新建语音预设' }).click()
    await page.getByRole('button', { name: 'audio.cpp / llama-swap' }).click()
    await page.getByLabel('语音服务地址').fill(baseUrl)
    await page.getByLabel('语音模型 ID').fill('drama3-test')
    await page.getByRole('tab', { name: '音色库' }).click()
    const library = () => page.getByRole('region', { name: '音色库', exact: true })
    async function addVoice(name: string, file: string, transcript: string, bytes: Buffer) {
      await library().getByRole('button', { name: '添加音色', exact: true }).click()
      await library().getByLabel('音色名称').fill(name)
      await library().getByLabel('参考逐字稿').fill(transcript)
      await library().getByLabel('参考音频', { exact: true }).setInputFiles({ name: file, mimeType: 'audio/wav', buffer: bytes })
      await expect(library().getByText(file, { exact: true })).toBeVisible()
      await expect(library().getByLabel('试听参考音频')).toBeVisible()
    }
    await addVoice('主角音色', 'reference.wav', '这是参考台词。', wav)
    await addVoice('配角音色', 'guest.wav', '我是配角。', audio(75))
    await page.getByRole('button', { name: '保存全局设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const voices = (await load()).global.voiceLibrary!
    const mainVoice = voices.find(({ name }) => name === '主角音色')!
    const guestVoice = voices.find(({ name }) => name === '配角音色')!
    await openEntityModules(page, '配音角色')
    await page.getByRole('button', { name: '配置角色语音', exact: true }).click()
    await page.getByRole('combobox', { name: '主音色', exact: true }).selectOption(mainVoice.id)
    const tryVoice = page.getByRole('button', { name: '试听主音色' })
    const recording = page.getByLabel('主音色参考录音')
    await expect(recording).toBeHidden(); await expect(page.getByText(baseUrl, { exact: true })).toBeHidden()
    await expect(page.getByRole('button', { name: '添加说话人' })).toBeHidden()
    await captureWindow(app, test.info().outputPath('role-voice.png'))
    const details = page.getByRole('button', { name: '服务详情' })
    await details.press('Enter'); await expect(page.getByText(baseUrl, { exact: true })).toBeVisible()
    await expect(page.getByText('drama3-test', { exact: true })).toBeVisible(); await details.press('Enter')
    await tryVoice.press('Enter'); await expect(recording).toBeVisible()
    await captureWindow(app, test.info().outputPath('role-voice-preview.png'))
    await page.getByRole('button', { name: '收起主音色试听' }).press('Enter')
    await expect(recording).toBeHidden(); expect(spoken).toHaveLength(0)
    await page.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await command({ type: 'send', sessionId, version: await version(), text: '请说台词' })
    const card = page.getByTestId('chat-message').filter({ hasText: '去车站。' })
    await expect(card).toBeVisible()
    const versionOne = (await load(sessionId)).session!.messages.at(-1)!
    expect(spoken).toHaveLength(0)
    async function manual(card: Locator, name: '生成语音' | '重新生成语音') {
      await card.getByRole('button', { name: '消息操作', exact: true }).press('Enter')
      await card.getByRole('button', { name, exact: true }).click()
      return page.getByRole('dialog', { name: '生成语音', exact: true })
    }
    await app.evaluate(() => {
      // 模拟旧的 60 秒限额已经到期，不影响测试里的其他等待。
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      AbortSignal.timeout = (ms) => ms === 60_000 ? AbortSignal.abort(new DOMException('达到旧拟写时限', 'TimeoutError')) : timeout(ms)
    })
    let dialog = await manual(card, '生成语音')
    const script = dialog.getByLabel('待朗读的台词')
    await expect(script).toHaveValue('去车站。')
    await script.fill('在车站见。')
    await dialog.getByRole('button', { name: '全文', exact: true }).press('Enter')
    await expect(script).toHaveValue('她强忍笑意，说：“去车站。”')
    await dialog.getByRole('button', { name: '仅台词' }).press('Enter')
    await expect(script).toHaveValue('在车站见。')
    await dialog.locator('summary').filter({ hasText: '表演指导' }).press('Enter')
    await captureWindow(app, test.info().outputPath('manual-voice.png'))
    const picker = dialog.getByLabel('本次表演指导模型')
    await expect(picker.locator('option:checked')).toContainText('跟随会话设置')
    await picker.selectOption(guideProfileId)
    await dialog.getByRole('button', { name: '拟写表演指导', exact: true }).click()
    const preview = dialog.getByLabel('带表演指导的台词')
    await expect(preview).toHaveValue('[带着笑意]在车站见。')
    expect(spoken).toHaveLength(0)
    expect(directionCalls).toHaveLength(1)
    const manualRequest = directionCalls[0]
    expect(manualRequest.model).toBe('direction-model')
    expect((await load(sessionId)).session!.settings.speechDirectionModelProfileId).toBeUndefined()
    expect(manualRequest.messages.map(({ role }) => role)).toEqual(['system', 'user'])
    expect(JSON.parse(manualRequest.messages[1].content)).toEqual({
      reply: '她强忍笑意，说：“去车站。”', spokenLines: [{ line: 1, text: '在车站见。' }],
      characterDefinition: '角色名称：车站向导\n身份与人设：帮旅客认路。\n性格：说话克制。\n角色背景：熟悉夜车。',
    })
    expect(manualRequest.tools ?? []).toEqual([])
    await preview.fill('[笑着说]在车站见。')
    direction = '```json\n[{"line":1,'
    directionStop = 'length'
    await dialog.getByRole('button', { name: '重新拟写表演指导', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('回复达到模型输出上限')
    await dialog.getByText('查看指导模型的回复原文', { exact: true }).click()
    await expect(dialog.getByLabel('指导模型的回复原文')).toHaveValue(direction)
    await expect(script).toHaveValue('在车站见。')
    await expect(preview).toHaveValue('[笑着说]在车站见。')
    expect(spoken).toHaveLength(0)
    directionStop = 'stop'
    await dialog.getByRole('button', { name: '生成语音', exact: true }).click()
    const player = card.getByLabel('播放角色语音', { exact: true })
    await expect(player).toBeVisible()
    const first = (await speech()).clips[0]
    expect(first).toMatchObject({ spokenText: '[笑着说]在车站见。', versionKey: versionOne.runId })
    expect(spoken[0]).toMatchObject({ input: '[笑着说]在车站见。', model: 'drama3-test', max_tokens: expect.any(Number), reference_text: '这是参考台词。', voice_ref: { type: 'base64' } })
    expect(spoken[0]).not.toHaveProperty('characterDefinition')
    expect(Buffer.from(spoken[0].voice_ref.data, 'base64').toString('ascii', 0, 4)).toBe('RIFF')
    await player.evaluate((element: HTMLAudioElement) => element.load())
    await expect.poll(() => player.evaluate((element: HTMLAudioElement) => element.duration)).toBe(0.5)

    failSpeech = true
    dialog = await manual(card, '重新生成语音')
    await expect(dialog.getByLabel('待朗读的台词')).toHaveValue('去车站。')
    await dialog.getByRole('combobox', { name: '本次音色' }).selectOption(guestVoice.id)
    await dialog.getByLabel('待朗读的台词').fill('临时修改的台词。')
    await dialog.getByRole('button', { name: '重新生成语音', exact: true }).click()
    await expect(card.getByRole('alert')).toContainText('HTTP 503')
    await expect(player).toHaveAttribute('src', new RegExp(`${first.id}\\.wav$`))
    expect(spoken.at(-1)).toMatchObject({ input: '临时修改的台词。', reference_text: '我是配角。' })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(480, 640))
    await card.getByRole('button', { name: '修改后重试' }).press('Enter')
    await expect(dialog.getByLabel('待朗读的台词')).toHaveValue('临时修改的台词。')
    await expect(dialog.getByRole('combobox', { name: '本次音色' })).toHaveValue(guestVoice.id)
    await expect(dialog.getByRole('button', { name: '重新生成语音', exact: true })).toBeInViewport()
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
    await captureWindow(app, test.info().outputPath('manual-retry-narrow.png'))
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await dialog.press('Escape'); await expect(dialog).toBeHidden()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 840))
    failSpeech = false
    await page.getByRole('button', { name: '会话设置', exact: true }).click()
    await page.getByRole('tab', { name: '对话显示' }).click()
    await page.getByLabel('回复语音模式').selectOption('play')
    await page.getByRole('switch', { name: '自动拟写表演指导', exact: true }).check()
    await page.getByLabel('默认表演指导模型').selectOption(guideProfileId)
    await page.getByRole('button', { name: '保存会话设置', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)

    reply = '只写旁白，没有对白。'
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    const current = page.locator(`[data-message-id="${versionOne.id}"]`)
    await expect(current).toContainText(reply)
    await expect(current.getByLabel('播放角色语音')).toHaveCount(0)
    await expect(current.getByRole('button', { name: '下载语音', exact: true })).toHaveCount(0)
    expect(spoken).toHaveLength(2)
    expect(directionCalls).toHaveLength(2)
    await test.step('自动提取的台词超长时记录失败，不请求拟写或合成', async () => {
      reply = `他说：「${'等'.repeat(4001)}」`
      const longRun = await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
      if (longRun.kind !== 'run') throw new Error('未启动生成')
      await expect.poll(async () => (await speech()).jobs.find(({ versionKey }) => versionKey === longRun.id)).toMatchObject({
        phase: 'failed', error: expect.stringContaining('最多 4000 字符'),
      })
      expect(spoken).toHaveLength(2)
      expect(directionCalls).toHaveLength(2)
    })
    const character = instances.find(({ moduleId }) => moduleId === 'character')!
    const characterEntry = (await load(sessionId)).session!.context.entries.find(({ source }) => source.kind === 'module' && source.instanceId === character.instanceId)!
    await command({ type: 'entry.save', sessionId, version: await version(), entryId: characterEntry.id,
      override: '{{char}}现在很着急。', mode: { kind: 'system' }, enabled: true })
    reply = '他低声说：「快走！」'
    direction = JSON.stringify([{ line: 1, before: '快走！', tag: '[压低声音]' }])
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    await expect(current.getByLabel('播放角色语音')).toBeVisible()
    expect(spoken.map(({ input }) => input)).toEqual(['[笑着说]在车站见。', '临时修改的台词。', '[压低声音]快走！'])
    expect(directionCalls.map(({ model }) => model)).toEqual(['direction-model', 'direction-model', 'direction-model'])
    expect(JSON.parse(directionCalls[2].messages[1].content)).toEqual({
      reply, spokenLines: [{ line: 1, text: '快走！' }], characterDefinition: '车站向导现在很着急。',
    })
    expect((await load(sessionId)).session!.settings).toMatchObject({ modelProfileId: chatProfileId, speechDirectionModelProfileId: guideProfileId })
    expect((await speech()).clips.find((clip) => clip.spokenText.includes('快走'))?.directionFallback).toBeUndefined()
    const livePlayer = current.getByLabel('播放角色语音')
    await expect.poll(() => livePlayer.evaluate((element: HTMLAudioElement) => element.currentTime)).toBeGreaterThan(0)

    await command({ type: 'message.version', sessionId, version: await version(), messageId: versionOne.id, runId: versionOne.runId! })
    await command({ type: 'message.save', sessionId, version: await version(), messageId: versionOne.id, role: 'assistant', text: '她说：「去公园。」', enabled: true })
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    await expect(page.getByRole('navigation', { name: '实体和会话', exact: true })).toBeVisible()
    await openSession(page, '配音会话')
    const restored = page.locator(`[data-message-id="${versionOne.id}"]`)
    await expect(restored.getByLabel('播放角色语音')).toHaveAttribute('src', new RegExp(`${first.id}\\.wav$`))
    await expect(restored.getByText('此音频与当前正文不一致，可以重新生成。')).toBeVisible()
    const download = restored.getByRole('button', { name: '下载语音', exact: true })
    const exportPath = join(profile, 'exported-speech.wav')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, exportPath)
    await download.click()
    await expect(download).toBeEnabled()
    expect(await readFile(exportPath)).toEqual(wav)

    await app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' })
    })
    await download.click()
    await expect(download).toBeEnabled()
    await expect(restored.getByRole('alert')).toHaveCount(0)
    await expect(restored.getByLabel('播放角色语音')).toHaveAttribute('src', new RegExp(`${first.id}\\.wav$`))
    expect(spoken).toHaveLength(3)
    await restored.getByRole('button', { name: '删除语音', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '删除语音', exact: true }).click()
    await expect(restored.getByLabel('播放角色语音')).toHaveCount(0)
    expect(await readFile(exportPath)).toEqual(wav)
    expect(spoken).toHaveLength(3)

    const passages = [
      '昨晚我绕过街角，沿着河堤走了很久，直到看见远处车站的灯。走到门口时，发现里面已经没人了。',
      '我原本想沿路返回，但又隐约听到栏杆后面有人喊我。声音很轻，我停了一会儿才听清。',
    ]
    direction = JSON.stringify([{ line: 99, before: '不可用', tag: '[轻声]' }, { line: 2, before: '我原本想沿路返回', tag: '[轻声]' }])
    reply = passages.map((passage) => `「${passage}」`).join('\n\n')
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    const longPlayer = restored.getByLabel('播放角色语音')
    await expect(longPlayer).toHaveCount(1)
    await expect.poll(() => longPlayer.evaluate((element: HTMLAudioElement) => element.duration)).toBe(1)
    expect(spoken.slice(3).map(({ input }) => input)).toEqual([passages[0], `[轻声]${passages[1]}`])
    expect(spoken.slice(3).every(({ options }) => options === undefined)).toBe(true)
    expect((await speech()).clips.find((clip) => clip.spokenText.includes(passages[0]))?.directionFallback).toBeUndefined()
    expect(directionCalls).toHaveLength(4)
    await page.reload()
    await expect(page.getByRole('navigation', { name: '实体和会话', exact: true })).toBeVisible()
    await openSession(page, '配音会话')
    await expect(restored.getByRole('alert')).toContainText('已跳过 1 条无法插入的表演指导')
    await expect(restored.getByRole('alert')).toContainText('原台词不存在第 99 行')
    await restored.getByText('查看指导模型的回复原文', { exact: true }).click()
    await expect(restored.getByLabel('指导模型的回复原文')).toHaveValue(direction)

    dialog = await manual(restored, '重新生成语音')
    await dialog.locator('summary').filter({ hasText: '表演指导' }).press('Enter')
    const retryPicker = dialog.getByLabel('本次表演指导模型')
    await expect(retryPicker.locator('option:checked')).toHaveText('跟随会话设置 · 导演模型')
    await retryPicker.selectOption(chatProfileId)
    direction = '[]'
    await dialog.getByRole('button', { name: '拟写表演指导', exact: true }).click()
    await expect(dialog.getByLabel('带表演指导的台词')).toHaveValue(passages.join('\n'))
    expect(directionCalls.at(-1)?.model).toBe('chat-model')
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('alertdialog', { name: '放弃未保存的修改？', exact: true }).getByRole('button', { name: '放弃修改', exact: true }).click()
    expect((await load(sessionId)).session!.settings.speechDirectionModelProfileId).toBe(guideProfileId)

    const { global: saved } = await load()
    const [local] = saved.speechPresets!
    if (local.provider !== 'local') throw new Error('本地语音预设未保存')
    await test.step('跟随默认的角色改用同地址的另一预设时，不沿用原来的自动配音授权', async () => {
      expect((await load(sessionId)).session!.settings.speech?.presetId).toBe(local.id)
      const other = { ...local, name: '新默认', id: randomUUID(), model: 'other' }
      await command({ type: 'global.save', config: { ...saved, speechPresets: [local, other], defaultSpeechPresetId: other.id } })
      reply = '他说：「新预设不应自动发送。」'
      const previous = directionCalls.length
      await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
      await expect(restored).toContainText(reply)
      await page.getByRole('button', { name: '会话设置', exact: true }).click()
      await page.getByRole('tab', { name: '对话显示' }).click()
      await expect(page.getByText(/语音预设、服务地址或模块已变化/)).toBeVisible()
      await expect(page.getByLabel('回复语音模式')).toHaveValue('paused')
      await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(directionCalls).toHaveLength(previous)
      expect(spoken).toHaveLength(5)
    })
    await command({ type: 'global.save', config: { ...(await load()).global, defaultSpeechPresetId: local.id, speechPresets: [{ ...local, baseUrl: `${baseUrl}/changed` }] } })
    reply = '他说：「这句不自动发送。」'
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    await expect(restored).toContainText(reply)
    expect((await speech()).jobs).toHaveLength(0)
    await expect(restored.getByLabel('播放角色语音')).toHaveCount(0)
    expect(spoken).toHaveLength(5)
    expect(chatModels).not.toHaveLength(0)
    expect(new Set(chatModels)).toEqual(new Set(['chat-model']))

    await openEntityModules(page, '配音角色')
    await page.getByRole('button', { name: '配置角色语音', exact: true }).click()
    const cast = page.locator('summary').filter({ hasText: '其他说话人' })
    await expect(cast).toContainText('0 人'); await cast.press('Enter')
    await page.getByRole('button', { name: '添加说话人', exact: true }).click()
    await expect(cast).toContainText('1 人待配置')
    await page.getByLabel('说话人名称').fill('路人')
    await page.getByLabel('说话人别名（可选）').fill('乘客')
    await page.getByRole('combobox', { name: '说话人音色', exact: true }).selectOption(guestVoice.id)
    await page.getByRole('button', { name: '试听说话人音色' }).press('Enter')
    await expect(page.getByLabel('说话人音色参考录音')).toBeVisible()
    await captureWindow(app, test.info().outputPath('role-voice-cast.png'))
    await cast.press('Enter'); await expect(cast).toContainText('1 人'); await expect(cast).not.toContainText('待配置')
    await page.getByRole('button', { name: '保存实体', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const entityWithCast = (await load()).entities.find((item) => item.id === entity.id)!
    const guest = (entityWithCast.instances.find(({ moduleId }) => moduleId === 'character-speech')!.config.speakers as { id: string }[])[0].id
    const lines = ['你来晚了。', '电车停了。', '那就走吧。']
    reply = `她说：「${lines[0]}」\n\n路人说：「${lines[1]}」\n\n她转身：「${lines[2]}」`
    const partialDirection = [{ line: 1, speakerId: 'primary' }, { line: 2, speakerId: guest, before: '电车', tag: '[无奈]' }, { line: 3, speakerId: '不存在的说话人' }]
    direction = JSON.stringify(partialDirection)
    const newGlobal = (await load()).global
    await command({ type: 'global.save', config: { ...newGlobal, appearance: { theme: 'dark', background: null }, speechPresets: [local] } })
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    await expect(restored.getByRole('alert')).toContainText('第 3 行的说话人未确认')
    expect(spoken).toHaveLength(5)
    const castRequest = JSON.parse(directionCalls.at(-1)!.messages[1].content)
    expect(castRequest.cast).toEqual([{ id: 'primary', name: '配音角色', aliases: '' }, { id: guest, name: '路人', aliases: '乘客' }])
    dialog = await manual(restored, '生成语音')
    const submit = dialog.getByRole('button', { name: '生成语音', exact: true })
    await expect(submit).toBeDisabled()
    await expect(dialog.getByLabel('第 1 行说话人')).toHaveValue('primary')
    await expect(dialog.getByLabel('第 2 行说话人')).toHaveValue(guest)
    await expect(dialog.getByLabel('第 3 行说话人')).toHaveValue('')
    await expect(dialog.getByLabel('第 2 行带表演指导的台词')).toHaveValue('[无奈]电车停了。')
    await dialog.getByLabel('第 3 行说话人').focus()
    await expect(dialog.getByLabel('第 3 行说话人')).toBeInViewport()
    await expect(submit).toBeInViewport()
    await captureWindow(app, test.info().outputPath('partial-speakers.png'))
    direction = JSON.stringify([...partialDirection, { line: 1, before: '不在台词中', tag: '[急促]' }])
    await dialog.getByRole('button', { name: '重新拟写表演指导', exact: true }).click()
    await expect(dialog.getByRole('alert')).toContainText('第 1 行找不到模型指定的原文片段')
    await dialog.getByText('查看指导模型的回复原文', { exact: true }).click()
    await expect(dialog.getByLabel('指导模型的回复原文')).toHaveValue(direction)
    await expect(dialog.getByRole('status')).toHaveText('第 3 行说话人未确认。')
    await expect(dialog.getByLabel('第 1 行说话人')).toHaveValue('primary')
    await expect(dialog.getByLabel('第 2 行说话人')).toHaveValue(guest)
    await expect(dialog.getByLabel('第 1 行带表演指导的台词')).toHaveValue(lines[0])
    await expect(dialog.getByLabel('第 2 行带表演指导的台词')).toHaveValue('[无奈]电车停了。')
    await expect(dialog.getByLabel('第 3 行说话人')).toHaveValue('')
    await expect(submit).toBeDisabled()
    await dialog.getByLabel('第 3 行说话人').selectOption('primary')
    await submit.click()
    await expect(restored.getByLabel('播放角色语音')).toHaveCount(1)
    const mixed = restored.getByLabel('播放角色语音')
    await mixed.evaluate((element: HTMLAudioElement) => element.load())
    await expect.poll(() => mixed.evaluate((element: HTMLAudioElement) => element.duration)).toBe(1.5)
    const requests = spoken.slice(5)
    expect(requests.map(({ input, reference_text }) => [input, reference_text])).toEqual([
      [lines[0], '这是参考台词。'], ['[无奈]电车停了。', '我是配角。'], [lines[2], '这是参考台词。'],
    ])
    expect(requests[0].voice_ref.data).toBe(requests[2].voice_ref.data)
    expect(requests[0].voice_ref.data).not.toBe(requests[1].voice_ref.data)
    const activeVersion = (await load(sessionId)).session!.messages.at(-1)!.runId
    expect((await speech()).clips.find(({ versionKey }) => versionKey === activeVersion)?.spokenText).toBe(`${lines[0]}\n[无奈]${lines[1]}\n${lines[2]}`)

    direction = JSON.stringify([{ line: 1, speakerId: 'primary' }, { line: 2, speakerId: guest }, { line: 3, speakerId: 'primary' }])
    await command({ type: 'regenerate', sessionId, version: await version(), messageId: versionOne.id })
    await expect.poll(() => spoken.length).toBe(11)
    await expect(restored.getByLabel('播放角色语音')).toHaveCount(1)
    expect(spoken.slice(8).map(({ input, reference_text }) => [input, reference_text])).toEqual([
      [lines[0], '这是参考台词。'], [lines[1], '我是配角。'], [lines[2], '这是参考台词。'],
    ])
    dialog = await manual(restored, '重新生成语音')
    const continuation = () => dialog.getByRole('checkbox', { name: '延续上一段表演', exact: true })
    await dialog.locator('summary').filter({ hasText: '表演指导' }).press('Enter')
    await expect(continuation()).not.toBeChecked()
    await dialog.getByLabel('待朗读的台词').fill([...passages, lines[1], lines[2]].join('\n'))
    for (const [i, id] of ['primary', 'primary', guest, 'primary'].entries()) {
      await dialog.getByRole('combobox', { name: `第 ${i + 1} 行说话人`, exact: true }).selectOption(id)
    }
    await dialog.getByLabel('待朗读的台词').fill([...passages, '新加一行', lines[1], lines[2]].join('\n'))
    await expect(dialog.getByLabel('第 3 行说话人')).toHaveValue('')
    await expect(dialog.getByLabel('第 4 行说话人')).toHaveValue(guest)
    await expect(dialog.getByRole('button', { name: '重新生成语音', exact: true })).toBeDisabled()
    await dialog.getByLabel('待朗读的台词').fill([...passages, lines[1], lines[2]].join('\n'))
    await expect(dialog.getByLabel('第 3 行说话人')).toHaveValue(guest)
    await continuation().check()
    await app.evaluate(() => {
      // 不实际等待三分钟。若合成任务仍使用旧总时限，它会在发请求前中止。
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      AbortSignal.timeout = (ms) => ms === 180_000 ? AbortSignal.abort(new DOMException('达到旧合成时限', 'TimeoutError')) : timeout(ms)
    })
    const previousAudio = await mixed.getAttribute('src')
    await dialog.getByRole('button', { name: '重新生成语音', exact: true }).click()
    await expect.poll(() => spoken.length).toBe(14)
    await expect(mixed).not.toHaveAttribute('src', previousAudio!)
    expect(spoken.slice(11).map(({ input, reference_text }) => [input, reference_text])).toEqual([
      [passages.join('\n'), '这是参考台词。'], [lines[1], '我是配角。'], [lines[2], '这是参考台词。'],
    ])
    expect(spoken[11].options).toMatchObject({ text_chunk_mode: 'tag_aware', text_chunk_size: expect.any(Number) })
    expect(spoken[11].options!.text_chunk_size).toBeLessThan(passages.join('\n').length)
    dialog = await manual(restored, '重新生成语音')
    await dialog.locator('summary').filter({ hasText: '表演指导' }).press('Enter')
    await expect(continuation()).not.toBeChecked()
    hangDirection = true
    const lastDirectionCount = directionCalls.length
    await dialog.getByRole('button', { name: '拟写表演指导', exact: true }).click()
    await expect.poll(() => directionCalls.length).toBe(lastDirectionCount + 1)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => hungDirectionFinished).toBe(true)
    expect(spoken).toHaveLength(14)
    const originalLibrary = (await load()).global
    await expect(command({ type: 'global.save', config: { ...originalLibrary, voiceLibrary: [mainVoice] } })).rejects.toThrow('实体「配音角色」 · 路人')
    await openEntityModules(page, '配音角色')
    await page.getByRole('button', { name: '配置角色语音', exact: true }).click()
    await page.getByRole('button', { name: '打开音色库', exact: true }).click()
    await library().getByRole('button', { name: '配角音色', exact: true }).click()
    await expect(library().getByText('实体「配音角色」 · 路人', { exact: true })).toBeVisible()
    await expect(library().getByRole('button', { name: '删除音色', exact: true })).toBeDisabled()

    const configured = await load(sessionId), styleId = randomUUID(), instanceId = randomUUID()
    await command({ type: 'global.save', config: { ...configured.global, statusPanels: [{ id: randomUUID(), fields: [], styles: [{ id: styleId, name: '会话音频', css: 'audio { width: 100% }', html: '<panel-resources type="audio" label="录音"></panel-resources>'  }] }] } })
    const member = configured.currentEntity!, descriptor = modules.find(m => m.moduleId === 'status-panel')!
    await command({ type: 'entity.save', ...member, instances: [...member.instances, { instanceId, name: '播放器', moduleId: descriptor.moduleId, configVersion: descriptor.configVersion, enabled: true, config: { styleId } }], confirmedRemovedIds: [], confirmedSessionIds: [] })
    await command({ type: 'module.include', sessionId, version: await version(), instanceId })
    await page.reload(); await openSession(page, '配音会话')
    const routed = page.frameLocator('iframe[title="会话音频"]').getByLabel('播放角色语音')
    await expect(routed).toHaveCount(1)
    await routed.evaluate((el: HTMLAudioElement) => el.load())
    await expect.poll(() => routed.evaluate((el: HTMLAudioElement) => el.duration)).toBeGreaterThan(0)
    await expect(restored.locator('audio')).toHaveCount(0)
    await restored.getByRole('button', { name: '删除语音', exact: true }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: '删除语音', exact: true }).click()
    await expect(routed).toHaveCount(0)
    expect(spoken).toHaveLength(14)
  } finally {
    await app.close()
    server.closeAllConnections()
    await new Promise<void>((done) => server.close(() => done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
