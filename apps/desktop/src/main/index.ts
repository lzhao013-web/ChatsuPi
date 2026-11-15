import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { isAbsolute, join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { channels, runIdSchema, saveProbeSchema } from '@chatsupi/core/contracts'
import { ProbeStore } from './store'
import { ProbeService } from './probe-service'
import { Credentials } from './credentials'
import { catalog, initialConfig, resolveProvider } from './provider'
import { ChatService } from '@chatsupi/core/chat'
import { ModuleRegistry } from '@chatsupi/core/modules'
import { chatCommandSchema, chatLoadSchema } from '@chatsupi/core/chat-contracts'
import { chatChannels } from '@chatsupi/core/channels'
import { character, instructions, textReference, userPersona, fileTools, webTools } from '@chatsupi/modules'
import { assistantPreset } from '../presets/assistant'
import { rpPreset } from '../presets/rp'

app.setName('ChatsuPi')
if (process.env.CHATSUPI_USER_DATA) {
  if (!isAbsolute(process.env.CHATSUPI_USER_DATA)) throw new Error('CHATSUPI_USER_DATA 必须是绝对路径')
  app.setPath('userData', process.env.CHATSUPI_USER_DATA)
}
const directory = fileURLToPath(new URL('.', import.meta.url))
let quitting = false
const backgroundTest = process.env.CHATSUPI_TEST_BACKGROUND === '1'
const probeEnabled = process.env.CHATSUPI_ENABLE_PROBE === '1' && (!app.isPackaged || backgroundTest)
function reportFatal(title: string, message: string): void {
  if (backgroundTest) console.error(`${title}: ${message}`)
  else dialog.showErrorBox(title, message)
}

async function bootstrap(): Promise<void> {
  if (!app.requestSingleInstanceLock()) { app.quit(); return }
  await app.whenReady()
  mkdirSync(app.getPath('userData'), { recursive: true })
  const store = new ProbeStore(join(app.getPath('userData'), 'chatsupi.sqlite'))
  const window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 480, minHeight: 600,
    title: 'ChatsuPi · 对话工作区', backgroundColor: '#f5f1fc', show: !backgroundTest,
    skipTaskbar: backgroundTest,
    webPreferences: {
      preload: join(directory, '../preload/index.cjs'),
      additionalArguments: probeEnabled ? ['--chatsupi-probe'] : [],
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      backgroundThrottling: !backgroundTest, offscreen: backgroundTest,
    },
  })
  window.setMenuBarVisibility(false)
  const credentials = new Credentials(store.db)
  const registry = new ModuleRegistry()
  registry.register(instructions); registry.register(textReference); registry.register(character); registry.register(userPersona)
  registry.register(fileTools); registry.register(webTools((provider) => credentials.searchKey(provider), (provider) => credentials.hasSearch(provider)))
  const onFatal = (): void => {
    reportFatal('ChatsuPi 存储错误', '运行结果未能可靠提交，应用将退出。下次启动会标记未完成运行，不自动重试。')
    app.exit(1)
  }
  const chat = new ChatService(store.db, {
    registry, presets: [assistantPreset, rpPreset], defaults: { provider: initialConfig.provider, maxTokens: 1024, temperature: null }, catalog,
    searchCredentials: { has: (provider) => credentials.hasSearch(provider), save: (provider, key) => credentials.saveSearch(provider, key) },
    credentials, validateModel: (settings) => { resolveProvider(settings) },
    prepare: (settings) => ({ ...resolveProvider(settings), options: {
      ...credentials.requestOptions(settings.provider), maxTokens: settings.maxTokens,
      ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
    } }),
    emit: (event) => { if (!window.webContents.isDestroyed()) window.webContents.send(chatChannels.event, event) },
    onFatal,
  })
  const service = new ProbeService(store, (event) => {
    if (!window.webContents.isDestroyed()) window.webContents.send(channels.event, event)
  }, onFatal, credentials)
  const rendererUrl = new URL(!app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? process.env.ELECTRON_RENDERER_URL
    : pathToFileURL(join(directory, '../renderer/index.html')).href).href

  const assertSender = (event: Electron.IpcMainInvokeEvent): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url.split('#')[0] !== rendererUrl.split('#')[0]) {
      throw new Error('拒绝来自非应用主页面的 IPC 请求')
    }
  }
  ipcMain.handle(chatChannels.load, (event, sessionId: unknown) => {
    assertSender(event)
    return chat.load(chatLoadSchema.parse(sessionId))
  })
  ipcMain.handle(chatChannels.command, (event, input: unknown) => {
    assertSender(event)
    const parsed = chatCommandSchema.safeParse(input)
    if (!parsed.success) throw new Error('命令参数不合法，请检查输入字段')
    return chat.command(parsed.data)
  })
  if (probeEnabled) {
  ipcMain.handle(channels.load, (event) => { assertSender(event); return service.load() })
  ipcMain.handle(channels.save, (event, input: unknown) => {
    assertSender(event)
    const parsed = saveProbeSchema.safeParse(input)
    if (!parsed.success) throw new Error('设置格式不合法，请检查输入字段')
    return service.save(parsed.data)
  })
  ipcMain.handle(channels.start, (event) => { assertSender(event); return service.start() })
  ipcMain.handle(channels.stop, (event, input: unknown) => {
    assertSender(event)
    service.stop(runIdSchema.parse(input))
  })
  }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
  app.on('second-instance', () => {
    if (backgroundTest) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void Promise.all([service.shutdown(), chat.shutdown()]).then(() => { store.close(); app.quit() }).catch(() => {
      reportFatal('ChatsuPi 退出错误', '未能正常提交运行终态，下次启动将检查未完成运行。')
      app.exit(1)
    })
  })
  app.on('window-all-closed', () => app.quit())
  await window.loadURL(rendererUrl)
}

void bootstrap().catch(() => {
  reportFatal('ChatsuPi 启动失败', '数据库、迁移或窗口初始化失败。未自动删除数据，请检查运行环境。')
  app.exit(1)
})
