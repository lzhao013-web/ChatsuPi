import { contextBridge, ipcRenderer } from 'electron'
import { channels, chatChannels, drawingChannels, imageChannels, speechChannels } from '@chatsupi/core/channels'
import type { SpeechApi, SpeechEvent } from '@chatsupi/core/speech'
import type { ImageAssetApi } from '@chatsupi/core/appearance'
import type { DesktopApi, ProbeEvent } from '@chatsupi/core/contracts'
import type { ChatApi, ChatEvent } from '@chatsupi/core/chat-contracts'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try { return await ipcRenderer.invoke(channel, ...args) }
  catch (error) {
    const prefix = `Error invoking remote method '${channel}': `
    if (error instanceof Error && error.message.startsWith(prefix)) throw new Error(error.message.slice(prefix.length).replace(/^Error: /, ''))
    throw error
  }
}
const api: DesktopApi = {
  available: process.argv.includes('--chatsupi-probe'),
  load: () => invoke(channels.load),
  history: (before) => invoke(channels.history, before),
  save: (input) => invoke(channels.save, input),
  start: () => invoke(channels.start),
  stop: (runId) => invoke(channels.stop, runId),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, message: ProbeEvent): void => callback(message)
    ipcRenderer.on(channels.event, listener)
    return () => ipcRenderer.removeListener(channels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupi', api)

const chat: ChatApi = {
  storageUsage: () => invoke(chatChannels.storageUsage),
  openStorageDirectory: (directory) => invoke(chatChannels.openStorageDirectory, directory),
  clearStorageCache: (kind) => invoke(chatChannels.clearStorageCache, kind),
  processRegex: (request) => invoke(chatChannels.processRegex, request),
  stopRegexProcessing: () => invoke(chatChannels.stopRegexProcessing),
  statusDesignCharacters: () => invoke(chatChannels.statusDesignCharacters),
  designStatusPanel: (jobId, request) => invoke(chatChannels.designStatusPanel, jobId, request),
  cancelStatusDesign: (jobId) => invoke(chatChannels.cancelStatusDesign, jobId),
  load: (sessionId) => invoke(chatChannels.load, sessionId),
  command: (command) => invoke(chatChannels.command, command),
  history: (query) => invoke(chatChannels.history, query),
  previewInput: (query) => invoke(chatChannels.previewInput, query),
  previewWorldBooks: (query) => invoke(chatChannels.previewWorldBooks, query),
  connectionModels: (connectionId) => invoke(chatChannels.connectionModels, connectionId),
  modelOutputLimits: () => invoke(chatChannels.modelOutputLimits),
  thinkingCapability: (provider) => invoke(chatChannels.thinkingCapability, provider),
  pickDirectory: (currentPath) => invoke(chatChannels.pickDirectory, currentPath),
  importWorldBook: (name, bytes) => invoke(chatChannels.importWorldBook, name, bytes),
  importPreset: (name, bytes, options) => invoke(chatChannels.importPreset, name, bytes, options),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: ChatEvent): void => callback(event)
    ipcRenderer.on(chatChannels.event, listener)
    return () => ipcRenderer.removeListener(chatChannels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupiChat', chat)
const drawing: import('@chatsupi/core/illustration').IllustrationApi = {
  cancel: id => invoke(drawingChannels.cancel, id),
  draftSources: (target) => invoke(drawingChannels.draftSources, target),
  draft: (target, input, modelProfileId) => invoke(drawingChannels.draft, target, input, modelProfileId),
  draw: (target, request) => invoke(drawingChannels.draw, target, request),
  saveKey: (service, key) => invoke(drawingChannels.saveKey, service, key),
}
contextBridge.exposeInMainWorld('drawing', drawing)
const images: ImageAssetApi = { importImage: (bytes) => invoke(imageChannels.import, bytes) }
contextBridge.exposeInMainWorld('chatsupiImages', images)

const speech: SpeechApi = {
  importReference: (name, bytes) => invoke(speechChannels.import, name, bytes),
  state: (id) => invoke(speechChannels.state, id),
  preview: (target) => invoke(speechChannels.preview, target),
  direct: (target, text, requestId, model) => invoke(speechChannels.direct, target, text, requestId, model),
  generate: (target, text, options) => invoke(speechChannels.generate, target, text, options),
  cancel: (sessionId, id) => invoke(speechChannels.cancel, sessionId, id),
  download: (sessionId, id) => invoke(speechChannels.download, sessionId, id),
  remove: (sessionId, id) => invoke(speechChannels.remove, sessionId, id),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: SpeechEvent) => callback(event)
    ipcRenderer.on(speechChannels.event, listener)
    return () => ipcRenderer.removeListener(speechChannels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupiSpeech', speech)
