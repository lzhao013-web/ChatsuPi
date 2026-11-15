import { describe, expect, it } from 'vitest'
import { providerSchema, saveProbeSchema } from './probe'

describe('IPC 配置边界', () => {
  it.each(['https://example.com/v1', 'http://127.0.0.1:8080/v1', 'http://localhost:8080/v1'])('允许受支持地址 %s', (baseUrl) => {
    expect(providerSchema.safeParse({ kind: 'openai-compatible', baseUrl, modelId: 'test' }).success).toBe(true)
  })
  it.each(['not-a-url', '', 'http://example.com/v1', 'file:///tmp/data', 'https://key@example.com', 'https://example.com?key=secret', 'https://example.com/#secret'])('拒绝不安全或携带凭据的地址 %s', (baseUrl) => {
    expect(providerSchema.safeParse({ kind: 'openai-compatible', baseUrl, modelId: 'test' }).success).toBe(false)
  })
  it('远程 HTTP 只有显式授权才允许，地址仍不允许嵌入凭据', () => {
    expect(providerSchema.safeParse({ kind: 'openai-compatible', baseUrl: 'http://100.64.0.1:8080/v1', modelId: 'test', allowInsecureHttp: true, authMode: 'none' }).success).toBe(true)
    expect(providerSchema.safeParse({ kind: 'openai-compatible', baseUrl: 'http://key@100.64.0.1:8080/v1', modelId: 'test', allowInsecureHttp: true }).success).toBe(false)
  })
  it('不接受任意 SQL 或执行命令', () => {
    expect(saveProbeSchema.safeParse({ sql: 'DROP TABLE probe_runs' }).success).toBe(false)
  })
})
