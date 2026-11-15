export const channels = {
  load: 'probe:load', save: 'probe:save', start: 'probe:start', stop: 'probe:stop', event: 'probe:event',
} as const

export const chatChannels = { load: 'chat:load', command: 'chat:command', event: 'chat:event' } as const
