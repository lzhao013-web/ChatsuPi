import { unpackWorkspace, type WorkspaceTransfer } from '../shared/workspace-transfer'
import { contextBridge, ipcRenderer } from 'electron'
import { chatChannels, desktopChannels, mediaModelChannels, codeMenuChannel, drawingChannels, imageChannels, speechChannels } from '@chatsupi/core/channels'
import type { SpeechApi, SpeechEvent } from '@chatsupi/core/speech'
import type { ImageAssetApi } from '@chatsupi/core/appearance'
import type { ChatApi, WorkspaceEvent } from '@chatsupi/core/chat-contracts'
import type { FlowTrialProgress, ProcessingDetail } from '@chatsupi/core/processing'
import type { AppMenuAction, DesktopApi, DesktopPlatform } from '../shared/desktop'

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try { return await ipcRenderer.invoke(channel, ...args) }
  catch (error) {
    const prefix = `Error invoking remote method '${channel}': `
    if (error instanceof Error && error.message.startsWith(prefix)) throw new Error(error.message.slice(prefix.length).replace(/^Error: /, ''))
    throw error
  }
}
// 原生菜单拿不到代码块正文。点在选区内时仍交给 Chromium 复制选中文字。
window.addEventListener('contextmenu', event => {
  if (!event.isTrusted || !(event.target instanceof Element)) return
  const code = event.target.closest('.markdown-body pre')?.querySelector('code')
  if (!code) return
  const selection = window.getSelection()
  if (selection && !selection.isCollapsed && selection.rangeCount &&
    Array.from(selection.getRangeAt(0).getClientRects()).some(rect =>
      event.clientX >= rect.left && event.clientX < rect.right && event.clientY >= rect.top && event.clientY < rect.bottom)) return
  const text = code.textContent
  if (!text) return
  event.preventDefault()
  void invoke(codeMenuChannel, text)
})

const chat: ChatApi = {
  copyText: (text) => invoke(chatChannels.copyText, text),
  exportNative: (file) => invoke(chatChannels.exportNative, file),
  storageUsage: (protectedImageIds) => invoke(chatChannels.storageUsage, protectedImageIds),
  openStorageDirectory: (directory) => invoke(chatChannels.openStorageDirectory, directory),
  clearStorageCache: (kind, images) => invoke(chatChannels.clearStorageCache, kind, images),
  configConflicts: () => invoke(chatChannels.configConflicts),
  resolveConfigConflict: (jobId, resolution) => invoke(chatChannels.resolveConfigConflict, jobId, resolution),
  processRegex: (request) => invoke(chatChannels.processRegex, request),
  stopRegexProcessing: () => invoke(chatChannels.stopRegexProcessing),
  processingDetail: (sessionId, runId) => invoke(chatChannels.processingDetail, sessionId, runId),
  trialProcessor: (id, request) => invoke(chatChannels.trialProcessor, id, request),
  trialFlow: async (id, request, progress) => {
    const listener = (_event: Electron.IpcRendererEvent, job: string, update: FlowTrialProgress) => {
      if (job === id) progress?.(update)
    }
    ipcRenderer.on(chatChannels.trialProgress, listener)
    try { return await invoke<ProcessingDetail>(chatChannels.trialFlow, id, request) }
    finally { ipcRenderer.removeListener(chatChannels.trialProgress, listener) }
  },
  cancelProcessorTrial: id => invoke(chatChannels.cancelProcessorTrial, id),
  previewEntityContent: (draft, refs, selections) => invoke(chatChannels.previewEntityContent, draft, refs, selections),
  statusDesignCharacters: () => invoke(chatChannels.statusDesignCharacters),
  designStatusPanel: (jobId, request) => invoke(chatChannels.designStatusPanel, jobId, request),
  cancelStatusDesign: (jobId) => invoke(chatChannels.cancelStatusDesign, jobId),
  load: (sessionId) => invoke(chatChannels.load, sessionId),
  workspace: (sessionId, deferUsage) => invoke<WorkspaceTransfer>(chatChannels.workspace, sessionId, deferUsage).then(unpackWorkspace),
  toolCall: (sessionId, runId, callId) => invoke(chatChannels.toolCall, sessionId, runId, callId),
  toolMessages: (sessionId, ids) => invoke(chatChannels.toolMessages, sessionId, ids),
  command: (command) => invoke(chatChannels.command, command),
  history: (query) => invoke(chatChannels.history, query),
  historyIndex: (query) => invoke(chatChannels.historyIndex, query),
  historyInput: (sessionId, runId) => invoke(chatChannels.historyInput, sessionId, runId),
  historyRequest: (sessionId, runId, sequence) => invoke(chatChannels.historyRequest, sessionId, runId, sequence),
  previewInput: (query) => invoke(chatChannels.previewInput, query),
  previewDraft: (query) => invoke(chatChannels.previewDraft, query),
  connectionModels: (id, jobId) => invoke(chatChannels.connectionModels, id, jobId),
  initialConnectionModels: (id, jobId) => invoke(chatChannels.initialConnectionModels, id, jobId),
  testConnection: (connection, jobId) => invoke(chatChannels.testConnection, connection, jobId),
  testModel: (id, revision, jobId) => invoke(chatChannels.testModel, id, revision, jobId),
  cancelModelRequest: (jobId) => invoke(chatChannels.cancelModelRequest, jobId),
  credentialStorage: () => invoke(chatChannels.credentialStorage),
  modelOutputLimits: () => invoke(chatChannels.modelOutputLimits),
  modelCapabilities: (connectionId, provider) => invoke(chatChannels.modelCapabilities, connectionId, provider),
  pickEntityFile: () => invoke(chatChannels.pickEntityFile),
  pickDirectory: (currentPath) => invoke(chatChannels.pickDirectory, currentPath),
  importWorldBook: (name, bytes) => invoke(chatChannels.importWorldBook, name, bytes),
  importPreset: (name, bytes, options) => invoke(chatChannels.importPreset, name, bytes, options),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: WorkspaceEvent): void => callback(event)
    ipcRenderer.on(chatChannels.event, listener)
    return () => ipcRenderer.removeListener(chatChannels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupiChat', chat)
const drawing: import('@chatsupi/core/illustration').IllustrationApi = {
  inspectComfy: (id, port, workflow) => invoke(drawingChannels.inspectComfy, id, port, workflow),
  cancelDraft: id => invoke(drawingChannels.cancelDraft, id),
  jobs: id => invoke(drawingChannels.jobs, id),
  action: (sessionId, id, action) => invoke(drawingChannels.action, sessionId, id, action),
  subscribe: callback => {
    const listener = (_event: Electron.IpcRendererEvent, sessionId: string) => callback(sessionId)
    ipcRenderer.on(drawingChannels.event, listener)
    return () => ipcRenderer.removeListener(drawingChannels.event, listener)
  },
  draftSources: (target) => invoke(drawingChannels.draftSources, target),
  draft: (target, input, modelProfileId) => invoke(drawingChannels.draft, target, input, modelProfileId),
  draw: (target, request) => invoke(drawingChannels.draw, target, request),
  hasKey: (service, url) => invoke(drawingChannels.hasKey, service, url),
  saveKey: (service, key, url) => invoke(drawingChannels.saveKey, service, key, url),
}
contextBridge.exposeInMainWorld('drawing', drawing)
const mediaModels: import('@chatsupi/core/media-models').MediaModelsApi = {
  list: (id, target) => invoke(mediaModelChannels.list, id, target),
  cancel: id => invoke(mediaModelChannels.cancel, id),
}
contextBridge.exposeInMainWorld('chatsupiMediaModels', mediaModels)
const images: ImageAssetApi = {
  importImage: (bytes) => invoke(imageChannels.import, bytes),
  saveImageAs: (id) => invoke(imageChannels.saveAs, id),
}
contextBridge.exposeInMainWorld('chatsupiImages', images)

const speech: SpeechApi = {
  audition: (id, service, voice) => invoke(speechChannels.audition, id, service, voice),
  listVoices: (id, preset, query) => invoke(speechChannels.listVoices, id, preset, query),
  cloneMiniMax: (id, request) => invoke(speechChannels.cloneMiniMax, id, request),
  cancelVoiceRequest: id => invoke(speechChannels.cancelVoiceRequest, id),
  hasKey: (provider, url) => invoke(speechChannels.hasKey, provider, url),
  saveKey: (provider, key, url) => invoke(speechChannels.saveKey, provider, key, url),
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

const desktopPlatform: DesktopPlatform = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : 'win32'
const desktop: DesktopApi = {
  platform: desktopPlatform,
  officialCatalog: job => invoke(desktopChannels.officialCatalog, job),
  officialDownload: (job, id, sha256) => invoke(desktopChannels.officialDownload, job, id, sha256),
  officialCancel: job => invoke(desktopChannels.officialCancel, job),
  onOfficialProgress: callback => {
    const listener = (_event: Electron.IpcRendererEvent, job: string, received: number) => callback(job, received)
    ipcRenderer.on(desktopChannels.officialProgress, listener)
    return () => ipcRenderer.removeListener(desktopChannels.officialProgress, listener)
  },
  integratedTitlebar: process.argv.includes('--chatsupi-integrated-titlebar'),
  onMenuAction: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, action: AppMenuAction) => callback(action)
    ipcRenderer.on(desktopChannels.menuAction, listener)
    return () => ipcRenderer.removeListener(desktopChannels.menuAction, listener)
  },
  showContextMenu: (entries) => invoke(desktopChannels.contextMenu, entries),
  setTitlebarTheme: (theme) => ipcRenderer.send(desktopChannels.titlebarTheme, theme),
}
contextBridge.exposeInMainWorld('chatsupiDesktop', desktop)
