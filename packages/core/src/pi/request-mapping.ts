import { attachmentLabel } from './messages'
import { sanitizeSurrogates } from '@earendil-works/pi-ai/utils/sanitize-unicode'
import type { Model, Api } from '@earendil-works/pi-ai'
import type { CompiledContext, ContextItem, RequestLocation, RequestSource, ToolGroup, ToolInfo } from '../contracts/chat'

type WireObject = Record<string, unknown>
const object = (value: unknown): WireObject | undefined => value !== null && typeof value === 'object' ? value as WireObject : undefined
const objects = (value: unknown): WireObject[] => Array.isArray(value) && value.every((item) => object(item) !== undefined) ? value as WireObject[] : []

type SourceIdentity = (item: ContextItem) => Pick<RequestSource, 'title' | 'origin' | 'activation'>
type ToolTurn = { id: string; calls: { id: string; name: string }[]; results: { id: string; images: number }[] }
const resultImages = (content: { type: string }[]) => content.filter(block => block.type === 'image').length

export function requestMapper(compiled: CompiledContext, identity: SourceIdentity, tools: ToolInfo[], budgetNotice: boolean) {
  const editable = new Map<number, { source: RequestSource; start: number; end: number }[]>()
  const items = new Map(compiled.items.map((item) => [item.entryId, item]))
  for (const { entryId, messageIndex, start, end } of compiled.mapping) {
    const item = items.get(entryId)!
    const kind = item.mode.kind === 'history' ? 'reference' : item.mode.kind === 'message' ? 'history' : 'system'
    const entry = { source: { id: entryId, kind, ...identity(item), locations: [] } satisfies RequestSource, start, end }
    const existing = editable.get(messageIndex)
    if (existing) existing.push(entry)
    else editable.set(messageIndex, [entry])
  }
  const historicalTurns = new Map<string, ToolTurn>()
  for (const message of compiled.messages) {
    if (message.toolGroupId === undefined) continue
    const native = message.native
    if (native.role === 'assistant') historicalTurns.set(message.toolGroupId, {
      id: message.toolGroupId, calls: native.content.filter((block) => block.type === 'toolCall'), results: [],
    })
    else if (native.role === 'toolResult') historicalTurns.get(message.toolGroupId)?.results.push({ id: native.toolCallId, images: resultImages(native.content) })
  }
  return (payload: unknown, model: Model<Api>, currentGroups: ToolGroup[]): RequestSource[] => {
    const body = object(payload)!
    const carrier = compiled.outputCarrier
    const gemini = model.api === 'google-generative-ai' || model.api === 'google-vertex'
    const anthropic = model.api === 'anthropic-messages'
    const responses = model.api === 'openai-responses'
    const conversationKey = gemini ? 'contents' : responses ? 'input' : 'messages'
    const wireMessages = objects(body[conversationKey])
    const messageLocations = new Map<number, RequestLocation>()
    const imageLocations = new Map<number, RequestLocation[]>()
    const toolLocations = new Map<string, RequestLocation[]>()
    const firstSystem = wireMessages[0]?.role === 'system' || wireMessages[0]?.role === 'developer'
    const systemBlock = anthropic ? objects(body.system)[0] : undefined
    const systemText = gemini ? objects(object(body.systemInstruction)?.parts)[0]?.text
      : anthropic ? systemBlock?.text : firstSystem ? wireMessages[0].content : undefined
    const systemPath = gemini ? ['systemInstruction', 'parts', 0, 'text']
      : anthropic ? ['system', 0, 'text'] : [conversationKey, 0, 'content']
    let cursor = !anthropic && firstSystem ? 1 : 0
    const next = () => {
      // Anthropic 的历史思考档位标记独立于对话消息。
      while (wireMessages[cursor]?.role === 'system' && wireMessages[cursor].output_config !== undefined
          && Array.isArray(wireMessages[cursor].content) && (wireMessages[cursor].content as unknown[]).length === 0) cursor++
      return wireMessages[cursor]
    }
    const trackTurn = (turn: ToolTurn): boolean => {
      if (responses) {
        const locations: RequestLocation[] = []
        const ids = new Map<string, string>()
        for (const call of turn.calls) {
          while (wireMessages[cursor]?.type === 'reasoning' || (wireMessages[cursor]?.type === 'message' && wireMessages[cursor].role === 'assistant')) {
            locations.push({ path: ['input', cursor++] })
          }
          const actual = wireMessages[cursor]
          const id = call.id.split('|')[0]
          const normalized = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64).replace(/_+$/, '')
          if (actual?.type !== 'function_call' || actual.name !== call.name || (actual.call_id !== id && actual.call_id !== normalized)) return false
          ids.set(call.id, actual.call_id)
          locations.push({ path: ['input', cursor++] })
        }
        while (wireMessages[cursor]?.type === 'reasoning' || (wireMessages[cursor]?.type === 'message' && wireMessages[cursor].role === 'assistant')) {
          locations.push({ path: ['input', cursor++] })
        }
        for (const { id } of turn.results) {
          const result = wireMessages[cursor]
          if (result?.type !== 'function_call_output' || !ids.has(id) || result.call_id !== ids.get(id)) return false
          locations.push({ path: ['input', cursor++] })
        }
        toolLocations.set(turn.id, locations)
        return true
      }
      const message = next()
      if (gemini) {
        if (message?.role !== 'model') return false
        const calls = objects(message.parts).flatMap((part) => {
          const call = object(part.functionCall)
          return call ? [call] : []
        })
        if (calls.length !== turn.calls.length || calls.some((call, index) => call.name !== turn.calls[index].name)) return false
        const locations: RequestLocation[] = [{ path: ['contents', cursor++] }]
        // Gemini 3 可在函数结果内携带图片。其他 Gemini 会把图片拆成紧随结果的用户消息。
        let resultIndex = 0
        while (resultIndex < turn.results.length) {
          const result = next(), parts = objects(result?.parts)
          if (result?.role !== 'user' || !parts.length || resultIndex + parts.length > turn.results.length) return false
          let images = 0
          for (const [index, part] of parts.entries()) {
            const expected = turn.results[resultIndex++]
            const callIndex = turn.calls.findIndex((call) => call.id === expected.id)
            const response = object(part.functionResponse)
            if (callIndex < 0 || !response || response.name !== calls[callIndex].name || response.id !== calls[callIndex].id) return false
            locations.push({ path: ['contents', cursor, 'parts', index] })
            images += expected.images
          }
          cursor++
          const attachment = next(), blocks = objects(attachment?.parts)
          if (images && attachment?.role === 'user' && blocks[0]?.text === 'Tool result image:' &&
            blocks.length === images + 1 && blocks.slice(1).every(block => object(block.inlineData))) locations.push({ path: ['contents', cursor++] })
        }
        toolLocations.set(turn.id, locations)
        return true
      }
      if (message?.role !== 'assistant') return false
      const calls = anthropic ? objects(message.content).filter((block) => block.type === 'tool_use') : objects(message.tool_calls)
      if (calls.length !== turn.calls.length) return false
      const ids = new Map<string, string>()
      for (const [index, expected] of turn.calls.entries()) {
        const actual = calls[index]
        const name = anthropic ? actual.name : object(actual.function)?.name
        const id = actual.id
        if (name !== expected.name || typeof id !== 'string'
          || (id !== expected.id && (!anthropic || id !== expected.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)))) return false
        ids.set(expected.id, id)
      }
      const locations: RequestLocation[] = [{ path: ['messages', cursor++] }]
      if (anthropic) {
        const result = next()
        if (result?.role !== 'user' || !Array.isArray(result.content)) return false
        const blocks = objects(result.content)
        if (blocks.length !== turn.results.length) return false
        for (const [index, { id }] of turn.results.entries()) {
          if (blocks[index].type !== 'tool_result' || blocks[index].tool_use_id !== ids.get(id)) return false
          locations.push({ path: ['messages', cursor, 'content', index] })
        }
        cursor++
      } else {
        for (const { id } of turn.results) {
          const result = next()
          if (result?.role !== 'tool' || result.tool_call_id !== ids.get(id)) return false
          locations.push({ path: ['messages', cursor++] })
        }
        // Chat Completions 通过紧随工具结果的一条用户消息发送图片。
        const images = turn.results.reduce((total, result) => total + result.images, 0)
        if (images) {
          const leading = next()
          const bridge = leading?.role === 'assistant' && leading.content === 'I have processed the tool results.' && leading.tool_calls === undefined
          const attachment = wireMessages[cursor + (bridge ? 1 : 0)], blocks = objects(attachment?.content)
          if (attachment?.role === 'user' && blocks[0]?.text === 'Attached image(s) from tool result:' &&
            blocks.length === images + 1 && blocks.slice(1).every(block => block.type === 'image_url')) {
            if (bridge) locations.push({ path: ['messages', cursor++] })
            locations.push({ path: ['messages', cursor++] })
          }
        }
      }
      toolLocations.set(turn.id, locations)
      return true
    }
    const first = compiled.messages[0]
    if (first?.role === 'system') {
      const text = sanitizeSurrogates(first.content)
      if (systemText === text || (budgetNotice && typeof systemText === 'string' && systemText.startsWith(`${text}\n\n[本次运行预算]\n`))) {
        messageLocations.set(0, { path: systemPath })
      }
    }
    // 只校验协议顺序中的下一段，不按正文搜索。顺序或配对不符时停止定位对话区。
    conversation: {
      for (const [index, logical] of compiled.messages.entries()) {
        if (logical.role === 'system') continue
        if (logical.toolGroupId !== undefined) {
          if (logical.role === 'assistant' && !trackTurn(historicalTurns.get(logical.toolGroupId)!)) break conversation
          continue
        }
        // Anthropic 忽略空白用户正文，两种协议都忽略空白助手正文。
        if (!logical.images?.length && !responses && !logical.content.trim() && (anthropic || logical.role === 'assistant')) continue
        const actual = next()
        const expectedRole = gemini && logical.role === 'assistant' ? 'model' : logical.role
        if (actual?.role !== expectedRole || actual.tool_calls !== undefined) break conversation
        const text = sanitizeSurrogates(logical.content)
        if (logical.images?.length) {
          const blocks = objects(gemini ? actual.parts : actual.content), offset = text.trim() ? 1 : 0
          if (blocks.length !== offset + logical.images.length * 2 || offset && blocks[0].text !== text) break conversation
          if (!logical.images.every(({ resourceId }, i) => {
            const label = blocks[offset + i * 2], image = blocks[offset + i * 2 + 1]
            return label.text === attachmentLabel(i, resourceId) && (gemini ? !!image.inlineData : image.type === (responses ? 'input_image' : anthropic ? 'image' : 'image_url'))
          })) break conversation
          const path = [conversationKey, cursor++, gemini ? 'parts' : 'content']
          if (offset) messageLocations.set(index, { path: [...path, 0, 'text'] })
          imageLocations.set(index, logical.images.map((_, i) => ({ path: [...path, offset + i * 2 + 1] })))
          continue
        }
        if (gemini) {
          const parts = objects(actual.parts)
          if (parts.length !== 1 || parts[0].text !== text || parts[0].thought === true) break conversation
          messageLocations.set(index, { path: ['contents', cursor, 'parts', 0, 'text'] })
          cursor++
          continue
        }
        const value = actual.content
        if (responses) {
          const blocks = objects(value)
          if (blocks.length !== 1 || blocks[0].type !== (logical.role === 'user' ? 'input_text' : 'output_text') || blocks[0].text !== text) break conversation
          messageLocations.set(index, { path: ['input', cursor++, 'content', 0, 'text'] })
          continue
        }
        if (typeof value === 'string' && value === text) messageLocations.set(index, { path: ['messages', cursor, 'content'] })
        else if (Array.isArray(value) && value.length === 1 && object(value[0])?.type === 'text' && object(value[0])?.text === text) {
          messageLocations.set(index, { path: ['messages', cursor, 'content', 0, 'text'] })
        } else break conversation
        cursor++
      }
      for (const group of currentGroups) {
        const [head, ...results] = group.messages
        if (head?.role !== 'assistant' || !trackTurn({ id: group.id,
          calls: head.content.filter((block) => block.type === 'toolCall'),
          results: results.flatMap((message) => message.role === 'toolResult' ? [{ id: message.toolCallId, images: resultImages(message.content) }] : []),
        })) break
      }
    }
    const carrierDescriptionPath = (): (string | number)[] | undefined => {
      if (!carrier) return
      const declarations = objects(body.tools)
      for (const [index, declaration] of declarations.entries()) {
        if (gemini) {
          const at = objects(declaration.functionDeclarations).findIndex((tool) => tool.name === carrier.tool.name)
          if (at !== -1) return ['tools', index, 'functionDeclarations', at, 'description']
        } else if ((anthropic || responses ? declaration.name : object(declaration.function)?.name) === carrier.tool.name) {
          return anthropic || responses ? ['tools', index, 'description'] : ['tools', index, 'function', 'description']
        }
      }
    }
    const descriptionPath = carrierDescriptionPath()
    const sources: RequestSource[] = []
    for (const [index, entries] of editable) {
      const location = messageLocations.get(index)
      const text = compiled.messages[index].content
      let logicalEnd = 0, actualEnd = 0
      for (const { source, start, end } of entries) {
        const actualStart = actualEnd + sanitizeSurrogates(text.slice(logicalEnd, start)).length
        actualEnd = actualStart + sanitizeSurrogates(text.slice(start, end)).length
        logicalEnd = end
        const range = { start: actualStart, end: actualEnd }
        const archiveRange = carrier?.ranges.find((part) => part.messageIndex === index)
        const archiveStart = archiveRange ? sanitizeSurrogates(carrier!.tool.description.slice(0, archiveRange.start + start)).length : 0
        const archiveEnd = archiveRange ? sanitizeSurrogates(carrier!.tool.description.slice(0, archiveRange.start + end)).length : 0
        sources.push({ ...source, locations: carrier
          ? descriptionPath && archiveRange && archiveStart < archiveEnd ? [{ path: descriptionPath, range: { start: archiveStart, end: archiveEnd } }] : []
          : [...(location && range.start < range.end ? [{ ...location, range }] : []), ...(imageLocations.get(index) ?? [])] })
      }
    }
    for (const [index, group] of [...historicalTurns.values(), ...currentGroups].entries()) sources.push({
      id: group.id, kind: 'tools', title: `第 ${index + 1} 组工具记录`, origin: index < historicalTurns.size ? '历史调用与结果' : '本次运行', locations: toolLocations.get(group.id) ?? [],
    })
    const declarations = objects(body.tools)
    for (const tool of [...tools, ...carrier ? [carrier.tool] : []]) {
      const locations: RequestLocation[] = []
      if (gemini) {
        for (const [groupIndex, group] of declarations.entries()) {
          const index = objects(group.functionDeclarations).findIndex((declaration) => declaration.name === tool.name)
          if (index !== -1) locations.push({ path: ['tools', groupIndex, 'functionDeclarations', index] })
        }
      } else {
        const index = declarations.findIndex((declaration) => (anthropic || responses ? declaration.name : object(declaration.function)?.name) === tool.name)
        if (index !== -1) locations.push({ path: ['tools', index] })
      }
      sources.push({ id: tool.key, kind: 'tools', title: tool.label, origin: '工具定义', locations })
    }
    return sources
  }
}
