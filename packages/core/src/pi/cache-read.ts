import type { Api } from '@earendil-works/pi-ai'

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Pi 将未上报的缓存读取量归零。在协议边界只保留字段是否存在，不保存原始事件。 */
export function reportedCacheRead(api: Api, chunk: unknown): boolean | undefined {
  if (!record(chunk)) return
  if (api === 'openai-responses' && (chunk.type === 'response.completed' || chunk.type === 'response.incomplete')) {
    if (!record(chunk.response) || !record(chunk.response.usage)) return
    const details = chunk.response.usage.input_tokens_details
    return record(details) && typeof details.cached_tokens === 'number'
  }
  if (api === 'openai-completions') {
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
    const usage = chunk.usage ?? (record(choice) ? choice.usage : undefined)
    if (!record(usage)) return
    const details = usage.prompt_tokens_details
    return typeof (record(details) ? details.cached_tokens : undefined) === 'number' ||
      typeof usage.prompt_cache_hit_tokens === 'number' || typeof usage.cached_tokens === 'number'
  }
  if ((api === 'google-generative-ai' || api === 'google-vertex') && record(chunk.usageMetadata)) {
    return typeof chunk.usageMetadata.cachedContentTokenCount === 'number'
  }
  if (api === 'anthropic-messages') {
    const usage = chunk.type === 'message_start' && record(chunk.message) ? chunk.message.usage : chunk.usage
    if (record(usage) && typeof usage.cache_read_input_tokens === 'number') return true
  }
}
