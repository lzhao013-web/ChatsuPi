export const channels = {
  load: 'probe:load', history: 'probe:history', save: 'probe:save', start: 'probe:start', stop: 'probe:stop', event: 'probe:event',
} as const

export const imageChannels = { import: 'images:import' } as const

export const chatChannels = { load: 'chat:load', history: 'chat:history', previewInput: 'chat:preview-input', command: 'chat:command', connectionModels: 'chat:connection-models', modelOutputLimits: 'chat:model-output-limits', thinkingCapability: 'chat:thinking-capability', pickDirectory: 'chat:pick-directory', event: 'chat:event' } as const
