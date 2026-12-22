export const mediaModelChannels = { list: 'media-models:list', cancel: 'media-models:cancel' } as const
export const codeMenuChannel = 'desktop:show-code-menu'
export const desktopChannels = {
  menuAction: 'desktop:menu-action',
  contextMenu: 'desktop:context-menu',
  titlebarTheme: 'desktop:titlebar-theme',
} as const
export const drawingChannels = { inspectComfy: 'drawing:inspect-comfy', cancel: 'drawing:cancel', draftSources: 'drawing:draft-sources', draft: 'drawing:draft', draw: 'drawing:draw', saveKey: 'drawing:key' } as const
export const imageChannels = { import: 'images:import', saveAs: 'images:save-as' } as const
export const speechChannels = { audition: 'speech:audition', cancelAudition: 'speech:cancel-audition', saveKey: 'speech:key', import: 'speech:import', state: 'speech:state', preview: 'speech:preview', direct: 'speech:direct', generate: 'speech:generate', cancel: 'speech:cancel', download: 'speech:download', remove: 'speech:remove', event: 'speech:event' } as const

export const chatChannels = { previewEntityContent: 'chat:preview-entity-content', processingDetail: 'chat:processing-detail', trialProcessor: 'chat:trial-processor', cancelProcessorTrial: 'chat:cancel-processor-trial', copyText: 'chat:copy-text', exportNative: 'chat:export-native', storageUsage: 'storage:usage', openStorageDirectory: 'storage:open-directory', clearStorageCache: 'storage:clear-cache', configConflicts: 'storage:config-conflicts', resolveConfigConflict: 'storage:resolve-config-conflict', processRegex: 'chat:process-regex', stopRegexProcessing: 'chat:stop-regex-processing', designStatusPanel: 'chat:design-status-panel', cancelStatusDesign: 'chat:cancel-status-design', statusDesignCharacters: 'chat:status-design-characters', load: 'chat:load', workspace: 'chat:workspace', toolCall: 'chat:tool-call', toolMessages: 'chat:tool-messages', history: 'chat:history', historyIndex: 'chat:history-index', historyInput: 'chat:history-input', historyRequest: 'chat:history-request', previewInput: 'chat:preview-input', previewDraft: 'chat:preview-draft', command: 'chat:command', connectionModels: 'chat:connection-models', modelOutputLimits: 'chat:model-output-limits', modelCapabilities: 'chat:model-capabilities', pickDirectory: 'chat:pick-directory', importWorldBook: 'chat:import-world-book', importPreset: 'chat:import-preset', event: 'chat:event' } as const
