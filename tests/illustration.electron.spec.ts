import { _electron as electron, expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ChatCommand } from '@chatsupi/core/chat-contracts'
import { configureModel } from './fixtures/global-config'
import { openSession } from './fixtures/session-navigation'

test('手动画面与角色插画共用本机预设，授权编辑不改写原请求，回复版本不串图', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'chatsupi-drawing-')), prompts: string[] = [], chats: string[] = [], job = randomUUID()
  const png = await readFile('apps/desktop/src/renderer/public/app-icon.png')
  let wantsTool = false, refId = '', uploads = 0
  const server = createServer(async (req,res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); const raw = Buffer.concat(chunks).toString()
    if (req.url === '/upload/image') { uploads++; res.end(JSON.stringify({ name: 'selected.png', subfolder: '' })); return }
    if (req.url === '/prompt') { prompts.push(JSON.parse(raw).prompt['6'].inputs.text); res.end(JSON.stringify({ prompt_id: job })) }
    else if (req.url === `/history/${job}`) res.end(JSON.stringify({ [job]: { outputs: { '9': { images: [{ filename: 'out.png', subfolder: '', type: 'output' }] } } } }))
    else if (req.url?.startsWith('/view?')) res.end(png)
    else { chats.push(raw); const tool = wantsTool; wantsTool = false; const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'illustrate', type: 'function', function: { name: 'generate_image', arguments: JSON.stringify({ scene: '场景初稿', extras: [0], references: [refId] }) } }] } : { role: 'assistant', content: '雨夜的车站' }; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(`data: ${JSON.stringify({ id: 'test', choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`) }
  })
  await new Promise<void>(done => server.listen(0,'127.0.0.1',done)); const address = server.address(); if (!address || typeof address === 'string') throw new Error('测试端口无效')
  const env: Record<string,string | undefined> = { ...process.env, CHATSUPI_USER_DATA: profile, CHATSUPI_TEST_BACKGROUND: '1' }; delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [resolve('apps/desktop')], env: Object.fromEntries(Object.entries(env).filter((e): e is [string,string] => e[1] !== undefined)) })
  try {
    const page = await app.firstWindow(), load = (id: string | null = null) => page.evaluate(id => window.chatsupiChat.load(id), id), command = (c: ChatCommand) => page.evaluate(c => window.chatsupiChat.command(c),c)
    const chatModelId = await configureModel(page, { provider: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: 'test-model', authMode: 'none' }, maxTokens: 256, temperature: null })
    const { global, modules } = await load(), preset = { id: randomUUID(), service: 'comfy' as const, name: '测试画室', port: address.port, outputNode: '9', workflow: JSON.stringify({ '6': { class_type: 'CLIPTextEncode', inputs: { text: '%prompt%' } }, '9': { class_type: 'SaveImage', inputs: {} } }) }
    const go = { id: randomUUID(), name: '拟写连接', kind: 'opencode-go' as const }
    const draftModel = { ...global.models.find(m => m.id === chatModelId)!, connectionId: go.id, id: randomUUID(), modelId: 'step-5-preview', name: '插画拟写模型' }
    await command({ type: 'global.save', config: { ...global, connections: [...global.connections, go], models: [...global.models, draftModel], chatPreferences: { ...global.chatPreferences, autoSessionTitle: false }, imagePresets: [{ ...preset, draftModelProfileId: draftModel.id }] } })
    await command({ type: 'connection.key', connectionId: go.id, key: 'synthetic-draft-key' })
    const created = await command({ type: 'entity.create', name: '画家', presetId: null }); if (created.kind !== 'entity') throw new Error('未创建实体')
    const entity = (await load()).entities.find(e => e.id === created.id)!, mod = modules.find(m => m.moduleId === 'illustration')!, instanceId = randomUUID()
    refId = await page.evaluate(bytes => window.chatsupiImages.importImage(new Uint8Array(bytes)), [...png])
    await command({ type: 'entity.save', ...entity, imageLibrary: [{ id: refId, name: '配色卡' }], instances: [{ instanceId, name: mod.name, moduleId: mod.moduleId, configVersion: 1, config: { ...mod.defaultConfig, permanent: '常驻水彩', presetId: preset.id }, enabled: true }], confirmedRemovedIds: [], confirmedSessionIds: [] })
    const s = await command({ type: 'session.create', entityId: entity.id, title: '绘图测试会话' }); if (s.kind !== 'session') throw new Error('未创建会话')
    const id = s.id, version = async () => (await load(id)).session!.version
    await app.evaluate((_electron, { id, port }) => {
      const fetch = globalThis.fetch
      globalThis.fetch = (input, init) => {
        const url = new URL(String(input))
        if (url.hostname === '127.0.0.1') return fetch(input, init)
        if (url.href !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') throw new Error('非预期的拟写接口')
        if (new Headers(init?.headers).get('x-opencode-session') !== id) return Promise.resolve(Response.json({ type: 'MissingSessionID' }, { status: 400 }))
        return fetch(`http://127.0.0.1:${port}/v1/chat/completions`, init)
      }
    }, { id, port: address.port })
    for (const text of ['月台场景','未来剧情']) await command({ type: 'message.insert', sessionId: id, version: await version(), role: 'assistant', text })
    await page.reload(); await openSession(page,'绘图测试会话'); const card = page.getByTestId('chat-message').first(); await card.getByRole('button',{ name: '消息操作',exact:true }).press('Enter'); await page.getByRole('button',{ name: '画一张',exact:true }).click()
    const dialog = page.getByRole('dialog',{ name:'画一张' }); await dialog.getByLabel('本次补充').fill('逆光')
    const scene = dialog.getByRole('textbox', { name: '画面描述', exact: true }), picker = dialog.getByLabel('本次画面描述模型')
    await expect(picker.locator('option:checked')).toContainText('插画拟写模型')
    await dialog.getByRole('button', { name: '根据上下文拟写，生成前编辑' }).click(); await expect(scene).toHaveValue('雨夜的车站'); expect(JSON.parse(chats[0]).model).toBe('step-5-preview')
    await picker.selectOption(chatModelId); await expect(scene).toHaveValue('雨夜的车站')
    await dialog.getByRole('button', { name: '根据上下文拟写，生成前编辑' }).click(); await expect(picker).toBeEnabled(); expect(JSON.parse(chats[1]).model).toBe('test-model')
    await dialog.getByRole('button',{ name:'生成插画' }).click(); await expect(card.locator('figure img')).toBeVisible(); expect(prompts[0]).toBe('常驻水彩\n\n雨夜的车站\n逆光'); expect(chats[0]).toContain('月台场景'); expect(chats[0]).not.toContain('未来剧情')
    expect(chats).toHaveLength(2); expect(uploads).toBe(0)
    const afterDrawing = await load(id); expect(afterDrawing.session!.settings.modelProfileId).toBe(chatModelId); expect(afterDrawing.global.imagePresets![0].draftModelProfileId).toBe(draftModel.id)
    const withRefs = JSON.parse(preset.workflow); withRefs['10'] = { class_type: 'LoadImage', inputs: { image: '%ref1%' } }
    await command({ type: 'global.save', config: { ...(await load()).global, imagePresets: [{ ...preset, workflow: JSON.stringify(withRefs) }] } })
    wantsTool = true; await command({ type: 'send', sessionId: id, version: await version(), text: '继续' }); await expect.poll(async () => (await load(id)).toolCalls[0]?.proposedText?.['提示词']).toContain('场景初稿')
    const call = (await load(id)).toolCalls[0]; const approval = page.getByTestId('tool-call').filter({ hasText: '需要你授权执行' }); await approval.getByText('查看或修改本次提示词').click(); await approval.getByLabel('提示词', { exact:true }).fill('仅本次修改'); await approval.getByRole('button', { name:'允许这次调用' }).click(); await expect.poll(async () => (await load(id)).runs[0].status).toBe('succeeded'); expect(prompts[1]).toBe('仅本次修改')
    const done = await load(id); expect(uploads).toBe(1); expect(done.toolCalls[0].args).toMatchObject({ scene: '场景初稿', references: [refId] }); const messageId = done.session!.messages.at(-1)!.id; expect(done.illustrations?.at(-1)).toMatchObject({ source: 'tool', runId: call.runId, messageId }); const reply = page.locator(`[data-message-id="${messageId}"]`); await expect(reply.locator('figure > img')).toBeVisible()
    await command({ type: 'regenerate', sessionId: id, version: await version(), messageId, allowTools: false }); await expect.poll(async () => (await load(id)).session!.messages.at(-1)!.runId).not.toBe(call.runId); await expect(reply.locator('figure')).toHaveCount(0)
    await command({ type:'message.version', sessionId:id, version: await version(), messageId, runId:call.runId }); await page.reload(); await openSession(page,'绘图测试会话'); await expect(reply.locator('figure > img')).toBeVisible()
  } finally { await app.close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(profile,{ recursive:true,force:true,maxRetries:5,retryDelay:100 }) }
})
