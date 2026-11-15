import { contextBridge, ipcRenderer } from 'electron'
import { channels, chatChannels } from '@chatsupi/core/channels'
import type { DesktopApi, ProbeEvent } from '@chatsupi/core/contracts'
import type { ChatApi, ChatEvent } from '@chatsupi/core/chat-contracts'

const api: DesktopApi = {
  available: process.argv.includes('--chatsupi-probe'),
  load: () => ipcRenderer.invoke(channels.load),
  save: (input) => ipcRenderer.invoke(channels.save, input),
  start: () => ipcRenderer.invoke(channels.start),
  stop: (runId) => ipcRenderer.invoke(channels.stop, runId),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, message: ProbeEvent): void => callback(message)
    ipcRenderer.on(channels.event, listener)
    return () => ipcRenderer.removeListener(channels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupi', api)

const chat: ChatApi = {
  load: (sessionId) => ipcRenderer.invoke(chatChannels.load, sessionId),
  command: (command) => ipcRenderer.invoke(chatChannels.command, command),
  subscribe: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, event: ChatEvent): void => callback(event)
    ipcRenderer.on(chatChannels.event, listener)
    return () => ipcRenderer.removeListener(chatChannels.event, listener)
  },
}
contextBridge.exposeInMainWorld('chatsupiChat', chat)
