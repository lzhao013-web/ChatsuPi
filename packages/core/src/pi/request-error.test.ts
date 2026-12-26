import { expect, it } from 'vitest'
import { inputMessages } from '../../test-fixtures/pi'
import { executeOnce, type ExecuteInput } from './execute'
import { resolveChatModel } from './models'

function send(fetch: ExecuteInput['options']['fetch']) {
  const model = resolveChatModel({ provider: { kind: 'openai-compatible', modelId: 'local', baseUrl: 'http://127.0.0.1:8080/v1' }, temperature: null, maxTokens: 512 })
  return executeOnce({ ...model, options: { apiKey: 'synthetic-key', fetch }, messages: inputMessages(), signal: new AbortController().signal })
}

it.each([[401, '认证失败'], [403, '权限'], [404, '接口地址'], [429, '额度'], [502, '服务异常'], [504, '超时']] as const)(
  '模型请求失败时只展示 HTTP %i 和安全提示', async (status, reason) => {
    const result = await send(async () => Response.json({ error: { message: 'private-response' } }, { status }))
    expect(result).toMatchObject({ status: 'failed', error: 'provider', hint: expect.stringContaining(reason) })
    expect(JSON.stringify(result)).toContain(`HTTP ${status}`)
    expect(JSON.stringify(result)).not.toMatch(/private-response|synthetic-key/)
  })

it.each([['ENOTFOUND', '解析'], ['ECONNREFUSED', '端口'], ['ETIMEDOUT', '超时']])('网络错误 %s 只展示对应处理建议', async (code, reason) => {
  const result = await send(async () => { throw new Error('private-detail', { cause: { code } }) })
  expect(result).toMatchObject({ status: 'failed', hint: expect.stringContaining(reason) })
  expect(JSON.stringify(result)).not.toContain('private-detail')
})
