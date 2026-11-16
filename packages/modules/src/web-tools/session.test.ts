import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { ModuleRegistry } from '@chatsupi/core/modules'
import type { ModuleInstance } from '@chatsupi/core/chat-contracts'
import { webTools } from './index'
import type { HttpRequest } from './http'
import type { fetchWeb } from './read'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('./http', async (original) => ({ ...await original<typeof import('./http')>(), publicRequest: request }))

it('实际模块反复解析仍复用会话快照，另一个会话不能读取该快照', async () => {
  const url = 'https://example.com/article'
  request.mockImplementation((async () => ({ status: 200, contentType: 'text/plain', url, text: 'x'.repeat(30000) })) satisfies HttpRequest)
  const registry = new ModuleRegistry(); registry.register(webTools(() => '', () => false))
  const instance: ModuleInstance = { instanceId: randomUUID(), moduleId: 'web-tools', name: '网页', configVersion: 1, enabled: true, config: { provider: 'tavily', search: false, fetch: true } }
  const execute = async (sessionId: string, args: object) => {
    const tool = registry.forSession({ workspaceDirectory: null, userPersona: null, sessionId }).tools(instance)[0].tool
    const result = await tool.execute('read', args, new AbortController().signal), text = result.content[0]
    if (text.type !== 'text') throw new Error('缺少文本结果')
    return JSON.parse(text.text) as Awaited<ReturnType<typeof fetchWeb>>
  }
  const first = await execute('a', { url })
  expect(first.next).not.toBeNull()
  const second = await execute('a', first.next!)
  expect(first.text + second.text).toBe('x'.repeat(30000))
  await expect(execute('b', first.next!)).rejects.toThrow('不属于此会话')
  expect(request).toHaveBeenCalledTimes(1)
})
