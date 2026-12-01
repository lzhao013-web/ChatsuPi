export function goCatalogEntry(id: string, options: { protocol?: string; context?: number; output?: number; effort?: string[] } = {}) {
  const protocol = options.protocol ?? 'chat-completions'
  return {
    type: 'chat', id, name: `目录模型 ${id}`, recommended_api: protocol,
    modalities: { input: ['text', 'image/png'], output: ['text'] },
    limit: { context: options.context ?? 100_000, output: options.output ?? 16_384 },
    api: { [protocol]: { base_url: 'https://not-opencode.example/api' } },
    capabilities: { reasoning: { supported: true, effort: options.effort } },
    cost: { text: { input: { price: 0.07, cache: { read: 0.003 } }, output: { price: 0.281 } } },
  }
}
