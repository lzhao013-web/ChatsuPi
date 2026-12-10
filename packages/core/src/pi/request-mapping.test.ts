import { afterEach, expect, it, vi } from 'vitest'
import { streamSimple as anthropicStream } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as compatibleStream } from '@earendil-works/pi-ai/api/openai-completions'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import type { Model } from '@earendil-works/pi-ai'
import { assistant, testModel } from '../../test-fixtures/pi'
import type { CompiledContext, ContextItem, RequestSource } from '../contracts/chat'
import { executeOnce } from './execute'
import { toPiMessages } from './messages'
import { requestMapper } from './request-mapping'
import { resolveChatModel } from './models'

const item = (id: string, mode: ContextItem['mode'], text: string): ContextItem => ({
  entryId: id, source: { kind: 'custom' }, label: id, text, mode, defaultText: null, defaultMode: null, issue: null,
  template: false, defaultTemplate: null, templateText: text, expandedText: text, position: null, excluded: null,
})
const toolCall = (id: string) => ({ type: 'toolCall' as const, id, name: 'lookup', arguments: {} })
const toolResult = (id: string) => ({ role: 'toolResult' as const, toolCallId: id, toolName: 'lookup', isError: false, content: [{ type: 'text' as const, text: id }], timestamp: 2 })
const identity = ({ label }: ContextItem) => ({ title: label, origin: '会话' })

function fixture(): CompiledContext {
  const system = { kind: 'system' as const }
  const question = { kind: 'message' as const, role: 'user' as const }
  const reference = { kind: 'history' as const, position: 'end' as const, role: 'assistant' as const }
  const note = '[历史内注入：注释]\n雨天备选\n[/历史内注入]'
  return {
    items: [item('系统一', system, '重复🙂'), item('系统二', system, '重复🙂'), item('问题', question, 'USER'), item('同正文', question, 'USER'), item('注释', reference, '雨天备选')],
    order: ['系统一', '系统二', '问题', '注释', '同正文'], bindings: [], variableErrors: [], replacedToolGroupIds: [], macroVariables: {},
    messages: [
      { role: 'system', content: '重复🙂\n\n重复🙂' },
      { role: 'user', content: 'USER' },
      { role: 'assistant', content: '', toolGroupId: 'tool-turn', native: { ...assistant(), stopReason: 'toolUse', content: ['call-a', 'call-b'].map(toolCall) } },
      ...['call-a', 'call-b'].map((id) => ({ role: 'toolResult' as const, content: id, toolGroupId: 'tool-turn', native: toolResult(id) })),
      { role: 'assistant', content: note },
      { role: 'user', content: 'USER' },
    ],
    mapping: [
      { entryId: '系统一', messageIndex: 0, start: 0, end: 4 }, { entryId: '系统二', messageIndex: 0, start: 6, end: 10 },
      { entryId: '问题', messageIndex: 1, start: 0, end: 4 }, { entryId: '注释', messageIndex: 5, start: 0, end: note.length },
      { entryId: '同正文', messageIndex: 6, start: 0, end: 4 },
    ],
  }
}

afterEach(() => { vi.unstubAllGlobals() })

it.each(['anthropic', 'openai-compatible', 'google-gemini', 'chatgpt-subscription'] as const)('%s 按实际请求字段定位重复正文、系统片段、注入及成对工具结果', async (provider) => {
  const isAnthropic = provider === 'anthropic'
  const gemini = provider === 'google-gemini'
    ? resolveChatModel({ provider: { kind: 'google-gemini', modelId: 'gemini-2.5-flash' }, maxTokens: 64, temperature: null }) : undefined
  const responses = provider === 'chatgpt-subscription'
    ? resolveChatModel({ provider: { kind: provider, modelId: 'gpt-5.5' }, maxTokens: null, temperature: null }) : undefined
  const model = { ...(responses?.model ?? gemini?.model ?? (isAnthropic ? anthropicProvider().getModels()[0] : testModel)), input: ['text', 'image'] as ('text' | 'image')[] }
  const compiled = fixture()
  compiled.messages[1] = { role: 'user', content: 'USER', images: [{ resourceId: 'photo-1', assetId: 'local-1' }] }
  const map = requestMapper(compiled, identity, [], true)
  let sources: RequestSource[] = []
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
    bodies.push(JSON.parse(init!.body as string))
    return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'test' } }), { status: 503, headers: { 'content-type': 'application/json' } })
  }))
  await executeOnce({ model, messages: toPiMessages(compiled.messages, model, () => ({ type: 'image', mimeType: 'image/png', data: 'AQID' })), signal: new AbortController().signal, budget: { calls: 5 },
    options: { apiKey: 'test-not-real', maxTokens: 64, onPayload: (payload, model) => { sources = map(payload, model, []) } },
    streamFn: responses?.streamFn ?? gemini?.streamFn ?? ((m, ctx, opts) => isAnthropic ? anthropicStream(m as Model<'anthropic-messages'>, ctx, opts) : compatibleStream(m as Model<'openai-completions'>, ctx, opts)) })
  expect(bodies).toHaveLength(1)
  const photo = sources.find(source => source.id === '问题')!.locations[1].path.reduce<unknown>((v, k) => (v as Record<string | number, unknown>)[k], bodies[0])
  expect(JSON.stringify(photo)).toContain('AQID'); expect(JSON.stringify(bodies[0])).not.toContain('local-1')
  const systemPath = gemini ? ['systemInstruction', 'parts', 0, 'text'] : isAnthropic ? ['system', 0, 'text'] : [responses ? 'input' : 'messages', 0, 'content']
  expect(sources.filter((source) => source.kind === 'system').map((source) => source.locations)).toEqual([
    [{ path: systemPath, range: { start: 0, end: 4 } }], [{ path: systemPath, range: { start: 6, end: 10 } }],
  ])
  expect(sources.find((source) => source.id === '注释')?.locations[0].path).toEqual(gemini ? ['contents', 3, 'parts', 0, 'text'] : isAnthropic ? ['messages', 3, 'content', 0, 'text'] : responses ? ['input', 6, 'content', 0, 'text'] : ['messages', 5, 'content'])
  expect(sources.find((source) => source.id === '同正文')?.locations[0].path).toEqual(gemini ? ['contents', 4, 'parts', 0, 'text'] : responses ? ['input', 7, 'content', 0, 'text'] : ['messages', isAnthropic ? 4 : 6, 'content'])
  expect(sources.find((source) => source.id === 'tool-turn')?.locations.map(({ path }) => path)).toEqual(gemini
    ? [['contents', 1], ['contents', 2, 'parts', 0], ['contents', 2, 'parts', 1]]
    : isAnthropic ? [['messages', 1], ['messages', 2, 'content', 0], ['messages', 2, 'content', 1]]
      : responses ? [['input', 2], ['input', 3], ['input', 4], ['input', 5]] : [['messages', 2], ['messages', 3], ['messages', 4]])
  const excerpts = sources.flatMap((source) => source.locations.flatMap(({ path, range }) => {
    const value = path.reduce<unknown>((object, part) => (object as Record<string | number, unknown>)[part], bodies[0])
    return range ? [(value as string).slice(range.start, range.end)] : []
  }))
  expect(excerpts).toEqual(['重复🙂', '重复🙂', 'USER', '[历史内注入：注释]\n雨天备选\n[/历史内注入]', 'USER'])
})

it('对话字段与协议顺序不符时，不搜索后方的同名正文', () => {
  const map = requestMapper(fixture(), identity, [], false)
  const sources = map({ messages: [{ role: 'system', content: '重复🙂\n\n重复🙂' }, { role: 'assistant', content: 'USER' }, { role: 'user', content: 'USER' }] }, testModel, [])
  expect(sources.find((source) => source.id === '问题')?.locations).toEqual([])
  expect(sources.find((source) => source.id === '同正文')?.locations).toEqual([])
  expect(sources.find((source) => source.id === '系统一')?.locations).toHaveLength(1)
})
