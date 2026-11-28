export const channels = {
  load: 'probe:load', history: 'probe:history', save: 'probe:save', start: 'probe:start', stop: 'probe:stop', event: 'probe:event',
} as const

export const drawingChannels = { cancel: 'drawing:cancel', draftSources: 'drawing:draft-sources', draft: 'drawing:draft', draw: 'drawing:draw', saveKey: 'drawing:key' } as const
export const imageChannels = { import: 'images:import' } as const

export const chatChannels = { storageUsage: 'storage:usage', openStorageDirectory: 'storage:open-directory', clearStorageCache: 'storage:clear-cache', processRegex: 'chat:process-regex', load: 'chat:load', history: 'chat:history', previewInput: 'chat:preview-input', previewWorldBooks: 'chat:preview-world-books', command: 'chat:command', connectionModels: 'chat:connection-models', modelOutputLimits: 'chat:model-output-limits', thinkingCapability: 'chat:thinking-capability', pickDirectory: 'chat:pick-directory', importWorldBook: 'chat:import-world-book', importPreset: 'chat:import-preset', event: 'chat:event' } as const
