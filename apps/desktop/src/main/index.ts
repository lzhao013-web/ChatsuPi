import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, shell, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { packWorkspace } from '../shared/workspace-transfer'
import { IllustrationStore } from '@chatsupi/core/illustration-store'
import { DrawingService } from './illustration/service'
import { inspectComfy } from './illustration/comfy-info'
import { ChatStore } from '@chatsupi/core/chat-store'
import { SpeechStore } from '@chatsupi/core/speech-store'
import { remoteVoiceSchema, speechPresetSchema, speechKeyProvider, miniCloneRequest, voiceQuery, speechGenerateOptionsSchema, speechTargetSchema, speechTextSchema } from '@chatsupi/core/speech'
import { SpeechService } from './speech/service'
import { createSpeechDirector } from './speech/direction'
import { z } from 'zod'
import { mediaCredentialScope, cloudService, manualDrawingSchema, imageTarget, sceneDraftSchema } from '@chatsupi/core/illustration'
import { automaticResourceSchema, contentDraftSchema, contentKind, contentRefSchema } from '@chatsupi/core/entity-content'
import { ImageAssets } from './image-assets'
import { OfficialResources } from './official-resources'
import { createChatNotifier } from './chat-notifications'
import { zhCN } from 'zod/locales'
import type { ZodIssue } from 'zod'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { storagePaths } from '@chatsupi/core/paths'
import { credentialStorageIssue } from './credentials'
import { openStorage } from './storage'
import { cleanOrphanImages, clearTokenizerFiles, compactDatabase, storageDirectories, storageUsage } from './storage-usage'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { logModelFailure } from './provider'
import { modelProxyFetch } from './model-proxy'
import { ModelImageInputs } from './model-image-inputs'
import { ContextTokenizers } from './context-tokenizers'
import { TokenizerClient } from './tokenizer-client'
import { chatGptFetch, ChatGptSubscription } from './chatgpt-subscription'
import { ChatService } from '@chatsupi/core/chat'
import { ModelRequests, checkConnection, checkModel } from './model-checks'
import { connectionProvider, resolveSessionSettings } from '@chatsupi/core/configuration'
import { mediaModelTarget } from '@chatsupi/core/media-models'
import { listMediaModels, builtinConnectionModels, listConnectionModels, modelCatalog, modelOutputLimits, resolveAutomaticImageInput, resolveAutomaticThinkingCapability, resolveChatModel, restoreOpenCodeGoCatalog } from '@chatsupi/core/pi'
import { providerSchema } from '@chatsupi/core/model'
import { ModuleRegistry, ToolError } from '@chatsupi/core/modules'
import { chatCommandSchema, chatHistorySchema, chatInputPreviewSchema, chatLoadSchema, connectionModelsSchema, pickDirectorySchema, toolCallView, toolGroupIndex, type ChatCommand, type ChatEvent, type WorkspaceEvent } from '@chatsupi/core/chat-contracts'
import { chatChannels, desktopChannels, mediaModelChannels, codeMenuChannel, imageChannels, drawingChannels, speechChannels } from '@chatsupi/core/channels'
import { awaitContextMenuSelection, buildApplicationMenuTemplate, desktopWindowChromeOptions, INTEGRATED_TITLEBAR_ARG, parseContextMenuEntries, titleBarOverlayOptions, usesIntegratedTitlebar } from './app-menu'
import { guideSettings } from './guide-settings'
import { validateMediaReferences } from './media-references'
import { imageAssetIdSchema, type GlobalAppearance } from '@chatsupi/core/appearance'
import { paletteWindowBackground } from '../shared/appearance-palette'
import { guideModules, upgradeGuideDefaults } from '../presets/guide'
import { migrateContextText, publicDownload, registerBuiltinModules, importSillyTavernWorldBook, importSillyTavernPreset } from '@chatsupi/modules'
import { importRemoteImage } from './remote-image'
import { entityFileLimit, shareSummary, sceneExportRequestSchema, entityBatchExportSchema, entityExportRequestSchema, nativeFileSchema } from '@chatsupi/core/exchange'
import { entityShare, sanitizeExportName, sceneShare, writeNativeJsonFile } from './entity-file'
import { presetImportLimit, presetImportOptionsSchema } from '@chatsupi/core/preset-contracts'
import { worldBookImportLimit } from '@chatsupi/core/world-books'
import { assistantExtensions, assistantPreset } from '../presets/assistant'
import { rpExtensions, rpPreset } from '../presets/rp'
import { externalHttpUrl } from '../shared/external-url'
import { processRegex, stopRegexProcessing } from '@chatsupi/core/regex'
import { flowTrialSchema, processingTrialSchema } from '@chatsupi/core/processing'
import { statusDesignRequestSchema, type RenderStatusPreview } from '@chatsupi/core/status-panel'
import { renderStatusPreview } from './status-preview'

function workspaceEvent(event: ChatEvent): WorkspaceEvent {
  if (event.type !== 'tools') return event
  const { update } = event
  if (update.kind === 'call') return { ...event, update: { ...update, call: toolCallView(update.call) } }
  if (update.kind === 'group') return { ...event, update: { ...update, group: toolGroupIndex(update.group) } }
  return event
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'chatsupi-image', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'chatsupi-audio', privileges: { standard: true, secure: true, stream: true } },
])
app.setName('ChatsuPi')
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'dev.chatsupi.desktop' : 'dev.chatsupi.desktop.dev')
const paths = storagePaths(homedir(), process.platform, process.env, app.getPath('userData'))
for (const path of [join(paths.state, 'electron'), join(paths.cache, 'electron')]) mkdirSync(path, { recursive: true, mode: 0o700 })
const electronState = join(paths.state, 'electron')
const legacyLocalState = join(dirname(paths.legacy), 'Local State')
if (!existsSync(join(electronState, 'Local State')) && existsSync(legacyLocalState)) copyFileSync(legacyLocalState, join(electronState, 'Local State'))
app.setPath('userData', electronState)
app.setPath('sessionData', electronState)
app.commandLine.appendSwitch('disk-cache-dir', join(paths.cache, 'electron'))
const directory = fileURLToPath(new URL('.', import.meta.url))
let quitting = false
const backgroundTest = process.env.CHATSUPI_TEST_BACKGROUND === '1'
function reportError(title: string, message: string): void {
  if (backgroundTest) console.error(`${title}: ${message}`)
  else dialog.showErrorBox(title, message)
}

function invalidParameters(label: string, issues: readonly ZodIssue[], root: string): Error {
  const details = issues.map(({ path, message }) => {
    const field = path.map((part) => typeof part === 'number' ? `[${part}]` : `.${String(part)}`).join('').replace(/^\./, '') || root
    return `${field}：${message}`
  }).join('；')
  return new Error(`${label}：${details}`)
}

function windowBackground(appearance: GlobalAppearance | undefined): string {
  return paletteWindowBackground(appearance?.palette, nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
}

async function bootstrap(): Promise<void> {
  if (!app.requestSingleInstanceLock()) { app.quit(); return }
  await app.whenReady()
  const store = await openStorage(paths, backgroundTest ? undefined : async (conflict) => {
    const buttons = conflict.diskValid
      ? ['保留磁盘上的修改', '用应用挂起版本覆盖（保留备份）', '退出应用']
      : ['用应用挂起版本覆盖（保留备份）', '退出应用']
    const detail = [
      `冲突文件：${conflict.path}`,
      conflict.diskValid
        ? '磁盘文件格式有效，可直接保留外部修改；若选择覆盖，磁盘当前文件会先另存为 .bak 备份。'
        : `${conflict.diskIssue ?? '磁盘文件格式无效。'}若选择覆盖，磁盘当前文件会先另存为 .bak 备份。`,
    ].join('\n')
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: '配置文件存在外部修改冲突',
      message: `上次未完成发布的配置文件「${conflict.path}」已在外部被修改`,
      detail,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    })
    if (conflict.diskValid) return response === 0 ? 'keep-disk' : response === 1 ? 'use-pending' : 'abort'
    return response === 0 ? 'use-pending' : 'abort'
  })
  const imageInputs = new ModelImageInputs(paths.state)
  const goCatalogFile = join(paths.state, 'opencode-go-catalog.json')
  if (existsSync(goCatalogFile)) {
    try {
      if (!restoreOpenCodeGoCatalog(JSON.parse(readFileSync(goCatalogFile, 'utf8')))) throw new Error('目录格式不合法')
    } catch { console.warn('无法读取上次获取的 OpenCode Go 目录，请在模型配置中重新获取') }
  }
  const images = new ImageAssets(paths.data)
  protocol.handle('chatsupi-image', (request) => images.response(request))
  const initialAppearance = store.configs.global().appearance
  nativeTheme.themeSource = initialAppearance?.theme ?? 'light'
  const integratedTitlebar = usesIntegratedTitlebar(process.platform, backgroundTest)
  const window = new BrowserWindow({
    width: 1280, height: 840, minWidth: 480, minHeight: 600,
    title: 'ChatsuPi · 对话工作区', backgroundColor: windowBackground(initialAppearance), show: !backgroundTest,
    skipTaskbar: backgroundTest,
    icon: nativeImage.createFromPath(join(app.getAppPath(), app.isPackaged ? 'out/renderer/app-icon.png' : 'src/renderer/public/app-icon.png')),
    ...desktopWindowChromeOptions(process.platform, backgroundTest, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: join(directory, '../preload/index.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      backgroundThrottling: !backgroundTest, offscreen: backgroundTest,
      ...(integratedTitlebar ? { additionalArguments: [INTEGRATED_TITLEBAR_ARG] } : {}),
    },
  })
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate({
    platform: process.platform,
    isPackaged: app.isPackaged,
    onAction: (action) => {
      if (!window.isDestroyed()) window.webContents.send(desktopChannels.menuAction, action)
    },
  })))
  if (process.platform !== 'darwin') window.setMenuBarVisibility(false)
  let titlebarTheme: 'light' | 'dark' | null = null
  const updateWindowBackground = () => {
    if (window.isDestroyed()) return
    window.setBackgroundColor(windowBackground(store.configs.global().appearance))
    if (integratedTitlebar && process.platform === 'win32') {
      const dark = titlebarTheme ? titlebarTheme === 'dark' : nativeTheme.shouldUseDarkColors
      window.setTitleBarOverlay(titleBarOverlayOptions(dark))
    }
  }
  nativeTheme.on('updated', updateWindowBackground)
  window.once('closed', () => nativeTheme.off('updated', updateWindowBackground))
  const credentials = store.credentials
  const chatGpt = new ChatGptSubscription(credentials, join(electronState, 'chatgpt-device-id'), () => store.configs.global().operationTimeouts?.chatGptRefresh)
  const rendererUrl = new URL(!app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? process.env.ELECTRON_RENDERER_URL
    : pathToFileURL(join(directory, '../renderer/index.html')).href).href
  const statusPreviewUrl = new URL('status-preview.html', rendererUrl).href
  const renderPanel: RenderStatusPreview = (design, theme, images, signal) => renderStatusPreview(statusPreviewUrl, design, theme, images, signal)
  const registry = new ModuleRegistry()
  const drawing = new DrawingService(new IllustrationStore(store.db), images, credentials,
    () => store.configs.global().operationTimeouts?.drawing, () => store.configs.global().webProxyUrl, (sessionId, published) => {
      if (quitting || window.webContents.isDestroyed()) return
      window.webContents.send(drawingChannels.event, sessionId)
      if (published) window.webContents.send(chatChannels.event, { type: 'resources.changed', sessionId } satisfies ChatEvent)
    }, () => onFatal())
  const speechStore = new SpeechStore(store.db), mediaChat = new ChatStore(store.db, store.configs)

  upgradeGuideDefaults(mediaChat)
  registerBuiltinModules(registry, { readKey: (provider) => credentials.searchKey(provider), hasKey: (provider) => credentials.hasSearch(provider) }, drawing.drawForTool, {
    settings: guideSettings(mediaChat, registry, (id, memberId) => chat.query.settingsSession(id, memberId), (session, field) => chat.query.readMemberSettings(session, field), applyCommand),
    isGuideSession: id => {
      const guide = mediaChat.guide()
      return !!guide && mediaChat.configurationSummary(id)?.entityId === guide.entityId
    },
    diagnose: args => chat.query.diagnose(args),
    historyReader: (...args) => chat.query.historyReader(...args),
    panelDraftOwner: id => chat.panelDraftOwner(id),
    readStatusPanel: (args, moduleId) => chat.panels.readStatusAssembly(args, moduleId),
    previewStatusPanel: (args, moduleId, images, signal) => {
      const design = chat.panels.statusPreviewDesign(args.source, moduleId)
      return renderPanel(design, args.theme ?? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'), images, signal)
        .then(feedback => ({ ...feedback, design }))
        .catch(cause => { throw new ToolError('未能生成宽窄预览，没有保存面板或执行动作。', { cause, code: 'unavailable' }) })
    },
    proposeStatusPanel: (args, module) => chat.panels.prepareStatusAssembly(args, module),
    resources: (kind, query) => chat.entities.configurationResources(kind, query),
    preset: id => chat.entities.configurationPreset(id),
    validateModuleAssembly: moduleIds => registry.validateModuleAssembly(moduleIds),
    entity: id => chat.entities.configurationEntity(id),
    saveEntity: async (entity, patch) => {
      const command = chatCommandSchema.parse({ type: 'entity.save', id: entity.id, revision: entity.revision, name: entity.name, instances: entity.instances,
        ...patch, confirmedRemovedIds: [], confirmedSessionIds: [] })
      await applyCommand(command)
    },
    savePreset: (entity, name) => chat.entities.saveConfigurationPreset(entity, name),
    scene: id => chat.entities.configurationScene(id),
    create: (...args) => chat.entities.createConfiguredEntity(...args),
    get members() { return chat.memberActions },
    target: id => chat.entities.configurationTarget(id),
    addRule: (id, version, name, text) => chat.addSessionInstruction(id, version, name, text),
    attach: (id, version, revision, module) => chat.attachSessionModule(id, version, revision, module),
  }, (config, voice, text, signal) => speech.synthesizeForTool(config, voice, text, signal))
  const onFatal = (): void => {
    reportError('ChatsuPi 存储错误', '运行结果未能可靠提交，应用将退出。下次启动会标记未完成运行，不自动重试。')
    app.exit(1)
  }
  // Windows 上探测通知支持也会注册快捷方式，隐藏窗口不接入原生通知。
  const notificationBackend = !backgroundTest
    ? { isSupported: () => Notification.isSupported(), create: (options: Electron.NotificationConstructorOptions) => new Notification(options) }
    : undefined
  const notifications = createChatNotifier(window, notificationBackend,
    () => store.configs.global().chatPreferences,
    (sessionId) => window.webContents.send(chatChannels.event, { type: 'session.open', sessionId } satisfies ChatEvent))
  const cacheDirectory = join(paths.cache, 'tokenizers')
  const tokenizerClient = new TokenizerClient(cacheDirectory)
  const tokenizers = new ContextTokenizers({
    cacheDirectory, execute: tokenizerClient.execute,
    timeouts: () => store.configs.global().operationTimeouts,
    proxyUrl: () => store.configs.global().webProxyUrl,
    changed: () => { if (!quitting && !window.webContents.isDestroyed()) window.webContents.send(chatChannels.event, { type: 'context.tokens' } satisfies ChatEvent) },
    apiKey: (connection, modelId) => connection.authMode === 'none' ? undefined : credentials.requestOptions(connectionProvider(connection, modelId), connection.id).apiKey,
  })
  const chatOptions: ConstructorParameters<typeof ChatService>[1] = {
    selectTokenCounter: tokenizers.select,
    readMessageImage: id => ({ type: 'image', mimeType: 'image/png', data: images.read(id).toString('base64') }),
    restoreEntityImages: (assets) => images.restoreEntityImages(assets),
    fetchImage: (url, signal, onProgress) => importRemoteImage(url, signal ?? new AbortController().signal, {
      download: (input) => publicDownload({ ...input, proxyUrl: store.configs.global().webProxyUrl }),
      import: (bytes) => images.import(bytes),
    }, onProgress),
    registry, guideModules, presets: [assistantPreset, rpPreset, ...assistantExtensions, ...rpExtensions], configs: store.configs, catalog: modelCatalog,
    searchCredentials: { has: (provider) => credentials.hasSearch(provider), save: (provider, key) => credentials.saveSearch(provider, key) },
    credentials, validateModel: resolveChatModel, reportedImageInput: imageInputs.get,
    prepare: (settings, connection, sessionId) => {
      const { model, streamFn, reasoning } = resolveChatModel(settings, imageInputs.get(connection.id, settings.provider.modelId))
      if (connection.kind === 'chatgpt-subscription') {
        if (!credentials.has(settings.provider, connection.id)) throw new Error('请先在全局模型配置中登录 ChatGPT 订阅连接')
        const request = chatGptFetch(connection.proxyUrl)
        let accessToken: string | undefined
        return {
          model,
          streamFn: async (m, context, options) => {
            const token = await chatGpt.accessToken(connection.id, request, options?.signal)
            options?.signal?.throwIfAborted()
            accessToken = token
            return streamFn(m, context, { ...options, apiKey: token })
          },
          onFailure: (diagnostic) => logModelFailure(settings.provider, diagnostic, !!connection.proxyUrl),
          diagnosticKey: () => accessToken,
          options: {
            fetch: request,
            ...(reasoning === undefined ? {} : { reasoning }),
          },
        }
      }
      const transport = connection.proxyUrl ? modelProxyFetch(connection.proxyUrl) : undefined
      return {
        model, streamFn,
        onFailure: (diagnostic) => logModelFailure(settings.provider, diagnostic, !!connection.proxyUrl),
        options: {
          ...(connection.kind === 'opencode-go' ? { sessionId } : {}),
          ...credentials.requestOptions(settings.provider, connection.id), maxTokens: settings.maxTokens ?? undefined,
          ...(transport ? { fetch: transport } : {}),
          ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
          ...(reasoning === undefined ? {} : { reasoning }),
        },
      }
    },
    emit: (event) => {
      if (event.type !== 'tool.approval' && !window.webContents.isDestroyed()) window.webContents.send(chatChannels.event, workspaceEvent(event))
      if (event.type === 'session.deleted') { speech.discard(event.sessionId); drawing.discard(event.sessionId) }
      if (!quitting && event.type === 'finished' && event.replySaved) queueMicrotask(() => {
        if (quitting) return
        void speech.afterReply(event.sessionId, event.runId).catch(() => console.warn('未能为本次回复自动安排语音'))
      })
      try {
        if (event.type === 'tool.approval' && (!event.pending || !quitting)) {
          notifications.approval(event, () => {
            if (quitting) return
            try {
              chat.command({ type: 'tool.approve', sessionId: event.sessionId, runId: event.runId, callId: event.callId, approvalId: event.approvalId, decision: 'deny' })
            } catch { console.warn('无法从系统通知拒绝工具调用，请在会话中查看当前状态') }
          })
        }
        if (!quitting && event.type === 'finished' && event.replySaved) notifications.reply(event.sessionId)
      } catch { console.warn('无法更新 ChatsuPi 系统通知') }
    },
    onFatal,
  }
  const speech = new SpeechService(speechStore, mediaChat, registry, createSpeechDirector(chatOptions.prepare), (event) => {
    if (quitting || window.webContents.isDestroyed()) return
    window.webContents.send(speechChannels.event, event)
    if (event.resultsChanged) window.webContents.send(chatChannels.event, { type: 'resources.changed', sessionId: event.sessionId } satisfies ChatEvent)
  }, c => credentials.mediaKey('speech', mediaCredentialScope(c.provider, c.baseUrl)), () => store.configs.global().operationTimeouts?.speech)
  protocol.handle('chatsupi-audio', (request) => speech.response(request))
  const chat = new ChatService(store.db, chatOptions)
  if (store.voiceLibraryComplete) speechStore.pruneReferences(new Set((store.configs.global().voiceLibrary ?? []).flatMap(({ reference }) => reference ? [reference.id] : [])))

  const assertSender = (event: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>): void => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url.split('#')[0] !== rendererUrl.split('#')[0]) {
      throw new Error('拒绝来自非应用主页面的 IPC 请求')
    }
  }
  const copyMenuItem = (label: string, text: string): MenuItemConstructorOptions => ({
    label, click: () => { void clipboard.writeText(text).catch(() => reportError('复制失败', '无法写入系统剪贴板，请重试。')) },
  })
  ipcMain.handle(chatChannels.copyText, (event, text: unknown) => {
    assertSender(event)
    return clipboard.writeText(z.string().min(1).parse(text))
  })
  ipcMain.handle(codeMenuChannel, (event, text: unknown) => {
    assertSender(event)
    Menu.buildFromTemplate([copyMenuItem('复制代码', z.string().min(1).parse(text))]).popup({ window })
  })
  ipcMain.handle(desktopChannels.contextMenu, (event, rawEntries: unknown) => {
    assertSender(event)
    const entries = parseContextMenuEntries(rawEntries)
    return awaitContextMenuSelection(({ onSelect, onClose }) => {
      const menu = Menu.buildFromTemplate(entries.map((entry): MenuItemConstructorOptions => {
        if ('type' in entry) return { type: 'separator' }
        return {
          label: entry.label,
          enabled: !entry.disabled,
          click: () => onSelect(entry.id),
        }
      }))
      menu.popup({ window, callback: onClose })
    })
  })
  ipcMain.on(desktopChannels.titlebarTheme, (event, rawTheme: unknown) => {
    try {
      assertSender(event)
      const parsed = z.enum(['light', 'dark']).safeParse(rawTheme)
      if (!parsed.success) return
      titlebarTheme = parsed.data
      if (integratedTitlebar && process.platform === 'win32' && !window.isDestroyed()) {
        window.setTitleBarOverlay(titleBarOverlayOptions(titlebarTheme === 'dark'))
      }
    } catch { /* 忽略非主页面发送的主题同步消息 */ }
  })
  window.webContents.on('context-menu', (event, { isEditable, selectionText, editFlags, linkURL }) => {
    event.preventDefault()
    const items: MenuItemConstructorOptions[] = []
    if (selectionText && isEditable && editFlags.canCut) items.push({ label: '剪切', role: 'cut' })
    if (selectionText && editFlags.canCopy) items.push({ label: '复制', role: 'copy' })
    if (isEditable) items.push({ label: '粘贴', role: 'paste', enabled: editFlags.canPaste })
    if (!isEditable && !selectionText) {
      const url = externalHttpUrl(linkURL)
      if (url) items.push(copyMenuItem('复制链接地址', url))
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window })
  })
  ipcMain.handle(chatChannels.storageUsage, (event, protectedImageIds: unknown) => {
    assertSender(event)
    const ids = z.array(imageAssetIdSchema).optional().parse(protectedImageIds)
    return storageUsage(paths, store.db, store.configs, ids)
  })
  ipcMain.handle(chatChannels.openStorageDirectory, async (event, key: unknown) => {
    assertSender(event)
    if (key !== 'config' && key !== 'data' && key !== 'state' && key !== 'cache' && key !== 'legacy') throw new Error('未知的数据目录')
    const directory = storageDirectories(paths)[key]
    if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) throw new Error('数据目录不存在')
    const error = await shell.openPath(directory); if (error) throw new Error(`无法打开目录：${error}`)
  })
  ipcMain.handle(chatChannels.clearStorageCache, async (event, kind: unknown, images: unknown) => {
    assertSender(event)
    if (kind === 'electron') return window.webContents.session.clearCache()
    if (kind === 'tokenizers') {
      if (tokenizers.loadingVocabulary) throw new Error('分词词表正在加载，请稍后再清理。')
      clearTokenizerFiles(paths)
      await tokenizers.clearVocabulary()
      return
    }
    if (kind === 'orphan-images') {
      const ids = z.array(imageAssetIdSchema)
      const selection = z.strictObject({ protectedIds: ids, confirmedIds: ids }).parse(images)
      await cleanOrphanImages(paths, store.db, store.configs, selection)
      return
    }
    if (kind === 'database') {
      compactDatabase(store.db)
      return
    }
    throw new Error('未知的缓存类型')
  })
  ipcMain.handle(chatChannels.configConflicts, (event) => {
    assertSender(event)
    return store.configs.pendingConflicts()
  })
  ipcMain.handle(chatChannels.resolveConfigConflict, (event, rawJobId: unknown, rawResolution: unknown) => {
    assertSender(event)
    const jobId = z.number().int().positive().parse(rawJobId)
    const resolution = z.enum(['keep-disk', 'use-pending']).parse(rawResolution)
    const result = store.configs.resolveConflict(jobId, resolution)
    if (store.configs.pendingConflicts().length === 0) store.configs.flush()
    return result
  })
  const modelLists = new Map<string, AbortController>()
  ipcMain.handle(mediaModelChannels.list, async (event, requestId: unknown, input: unknown) => {
    assertSender(event)
    const id = z.uuid().parse(requestId), target = mediaModelTarget.parse(input)
    if (modelLists.has(id)) throw new Error('模型列表请求已在进行。')
    const key = target.provider === 'local' || target.provider === 'comfy' || target.provider === 'qwen' ? '' : credentials.mediaKey(target.kind, mediaCredentialScope(target.provider, target.provider === 'compatible' ? target.baseUrl : undefined))
    const controller = new AbortController()
    modelLists.set(id, controller)
    try { return await listMediaModels(target, key, { signal: controller.signal, timeoutMilliseconds: store.configs.global().operationTimeouts?.modelList }) }
    finally { modelLists.delete(id) }
  })
  ipcMain.handle(mediaModelChannels.cancel, (event, id: unknown) => { assertSender(event); modelLists.get(z.uuid().parse(id))?.abort() })
  ipcMain.handle(speechChannels.audition, (event, id, config, voice) => { assertSender(event); return speech.audition(z.uuid().parse(id), speechPresetSchema.parse(config), remoteVoiceSchema.parse(voice)) })
  ipcMain.handle(speechChannels.listVoices, (event, id, preset, query) => { assertSender(event); return speech.listVoices(z.uuid().parse(id), speechPresetSchema.parse(preset), voiceQuery.parse(query)) })
  ipcMain.handle(speechChannels.cloneMiniMax, (event, id, input) => { assertSender(event); return speech.cloneMiniMax(z.uuid().parse(id), miniCloneRequest.parse(input)) })
  ipcMain.handle(speechChannels.cancelVoiceRequest, (event, id) => { assertSender(event); speech.cancelVoiceRequest(z.uuid().parse(id)) })
  ipcMain.handle(speechChannels.import, (event, name: unknown, bytes: unknown) => { assertSender(event); return speech.importReference(name, bytes) })
  ipcMain.handle(speechChannels.state, (event, sessionId: unknown) => { assertSender(event); return speech.state(z.uuid().parse(sessionId)) })
  ipcMain.handle(speechChannels.preview, (event, target: unknown) => { assertSender(event); return speech.preview(speechTargetSchema.parse(target)) })
  ipcMain.handle(speechChannels.direct, (event, target: unknown, text: unknown, requestId: unknown, model: unknown) => {
    assertSender(event)
    return speech.direct(speechTargetSchema.parse(target), speechTextSchema.parse(text), z.uuid().parse(requestId), z.uuid().optional().parse(model))
  })
  ipcMain.handle(speechChannels.generate, (event, target: unknown, text: unknown, options: unknown) => {
    assertSender(event)
    speech.generate(speechTargetSchema.parse(target), speechTextSchema.parse(text), speechGenerateOptionsSchema.parse(options))
  })
  ipcMain.handle(speechChannels.cancel, (event, sessionId: unknown, id: unknown) => { assertSender(event); speech.cancel(z.uuid().parse(sessionId), z.uuid().parse(id)) })
  ipcMain.handle(speechChannels.download, async (event, sessionId: unknown, clipId: unknown) => {
    assertSender(event)
    const id = z.uuid().parse(clipId)
    const wav = speechStore.clipAudio(z.uuid().parse(sessionId), id)
    if (!wav) throw new Error('这段语音已不存在。')
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: '下载语音', defaultPath: join(app.getPath('downloads'), `角色语音-${id.slice(0, 8)}.wav`),
      filters: [{ name: 'WAV 音频', extensions: ['wav'] }],
    })
    if (!canceled && filePath) await writeFile(filePath, wav)
  })
  ipcMain.handle(speechChannels.remove, (event, sessionId: unknown, id: unknown) => { assertSender(event); speech.remove(z.uuid().parse(sessionId), z.uuid().parse(id)) })
  ipcMain.handle(drawingChannels.inspectComfy, async (event, requestId: unknown, port: unknown, workflow: unknown) => {
    assertSender(event)
    const id = z.uuid().parse(requestId), controller = new AbortController()
    if (modelLists.has(id)) throw new Error('检查已在进行。')
    const ms = store.configs.global().operationTimeouts?.modelList
    const signal = ms === undefined ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(ms)])
    modelLists.set(id, controller)
    try { return await inspectComfy(z.int().min(1).max(65535).parse(port), z.string().max(1_000_000).parse(workflow), signal) }
    finally { modelLists.delete(id) }
  })
  ipcMain.handle(drawingChannels.cancelDraft, (event, id) => { assertSender(event); drawing.cancelDraft(z.uuid().parse(id)) })
  ipcMain.handle(drawingChannels.jobs, (event, id) => { assertSender(event); return drawing.jobs(z.uuid().parse(id)) })
  ipcMain.handle(drawingChannels.action, (event, sessionId, id, action) => {
    assertSender(event)
    drawing.action(z.uuid().parse(sessionId), z.uuid().parse(id), z.enum(['stop', 'resume', 'dismiss']).parse(action))
  })
  const drawingScope = (service: unknown, url: unknown) => mediaCredentialScope(cloudService.parse(service), z.string().optional().parse(url))
  ipcMain.handle(drawingChannels.hasKey, (event, service, url) => { assertSender(event); return credentials.hasMediaKey('drawing', drawingScope(service, url)) })
  ipcMain.handle(drawingChannels.saveKey, (event, service, key, url) => { assertSender(event); credentials.saveMediaKey('drawing', drawingScope(service, url), z.string().trim().max(4096).parse(key)) })
  const speechScope = (provider: unknown, url: unknown) => mediaCredentialScope(speechKeyProvider.parse(provider), z.string().optional().parse(url))
  ipcMain.handle(speechChannels.hasKey, (event, provider, url) => { assertSender(event); return credentials.hasMediaKey('speech', speechScope(provider, url)) })
  ipcMain.handle(speechChannels.saveKey, (event, provider, key, url) => { assertSender(event); credentials.saveMediaKey('speech', speechScope(provider, url), z.string().trim().max(4096).parse(key)) })
  ipcMain.handle(drawingChannels.draftSources, (event, target: unknown) => {
    assertSender(event)
    return chat.sceneDraftSources(imageTarget.parse(target))
  })
  ipcMain.handle(drawingChannels.draft, (event, input: unknown, draft: unknown, modelProfileId: unknown) => {
    assertSender(event)
    return drawing.previewDraft(imageTarget.parse(input), chat, sceneDraftSchema.parse(draft), z.uuid().optional().parse(modelProfileId))
  })
  ipcMain.handle(drawingChannels.draw, (event, input, request) => {
    assertSender(event)
    return drawing.draw(imageTarget.parse(input), chat, manualDrawingSchema.parse(request))
  })
  ipcMain.handle(imageChannels.import, (event, bytes: unknown) => { assertSender(event); return images.import(bytes) })
  ipcMain.handle(imageChannels.saveAs, async (event, input: unknown) => {
    assertSender(event)
    const parsed = imageAssetIdSchema.safeParse(input)
    if (!parsed.success) throw new Error('图片素材 ID 无效。')
    const id = parsed.data
    images.assertExists(id)
    const { ext } = images.exportSource(id)
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: '图片另存为', defaultPath: join(app.getPath('downloads'), `图片-${id.slice(0, 8)}.${ext}`),
      filters: [{ name: ext === 'jpg' ? 'JPEG 图片' : 'PNG 图片', extensions: [ext] }],
    })
    if (canceled) return false
    await images.copyTo(id, filePath)
    return true
  })
  ipcMain.handle(chatChannels.processRegex, (event, input: unknown) => {
    assertSender(event); return processRegex(input, store.configs.global().operationTimeouts?.regex)
  })
  ipcMain.handle(chatChannels.stopRegexProcessing, (event) => { assertSender(event); stopRegexProcessing() })
  ipcMain.handle(chatChannels.load, (event, sessionId: unknown) => {
    assertSender(event)
    return chat.load(chatLoadSchema.parse(sessionId))
  })
  ipcMain.handle(chatChannels.workspace, (event, sessionId: unknown, deferUsage: unknown) => {
    assertSender(event)
    return chat.query.workspace(chatLoadSchema.parse(sessionId), deferUsage === true).then(packWorkspace)
  })
  ipcMain.handle(chatChannels.toolCall, (event, sessionId, runId, callId) => {
    assertSender(event)
    return chat.query.toolCall(z.uuid().parse(sessionId), z.uuid().parse(runId), z.string().parse(callId))
  })
  ipcMain.handle(chatChannels.toolMessages, (event, sessionId, groupIds) => {
    assertSender(event)
    return chat.query.toolMessages(z.uuid().parse(sessionId), z.array(z.uuid()).min(1).parse(groupIds))
  })
  const modelRequests = new ModelRequests()
  window.webContents.on('did-start-navigation', (_, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) modelRequests.cancelAll()
  })
  window.webContents.on('render-process-gone', () => modelRequests.cancelAll())
  ipcMain.handle(chatChannels.cancelModelRequest, (event, job: unknown) => {
    assertSender(event)
    modelRequests.cancel(z.uuid().parse(job))
  })
  ipcMain.handle(chatChannels.testConnection, (event, input: unknown, job: unknown) => {
    assertSender(event)
    return modelRequests.run(z.uuid().parse(job), signal => checkConnection(input, signal, store.configs.global().operationTimeouts?.modelList))
  })
  ipcMain.handle(chatChannels.testModel, (event, profile: unknown, revision: unknown, job: unknown) => {
    assertSender(event)
    const global = store.configs.global()
    if (global.revision !== revision) throw new Error('模型配置已更新，请重新选择。')
    const { model, connection } = resolveSessionSettings(global, { modelProfileId: z.uuid().parse(profile), userPersonaId: null, workspaceDirectory: null })
    const id = z.uuid().parse(job)
    return modelRequests.run(id, signal => checkModel(chatOptions.prepare(model, connection, id), signal, global.runBudget?.requestMilliseconds))
  })
  function savedConnection(input: unknown) {
    const id = connectionModelsSchema.parse(input)
    const global = store.configs.global()
    const connection = global.connections.find(item => item.id === id)
    if (!connection) throw new Error('全局连接不存在，请先保存连接')
    return { connection, timeoutMilliseconds: global.operationTimeouts?.modelList }
  }
  ipcMain.handle(chatChannels.initialConnectionModels, (event, input: unknown, job: unknown) => {
    assertSender(event)
    const saved = savedConnection(input)
    return modelRequests.run(z.uuid().parse(job), async signal => {
      const { connection } = saved
      const models = builtinConnectionModels(connection)
      if (models.length || connection.kind === 'google-vertex' || connection.kind === 'chatgpt-subscription') return { source: 'builtin', models }
      return { source: 'service', models: await loadModels(saved, signal) }
    })
  })
  ipcMain.handle(chatChannels.connectionModels, (event, input: unknown, job: unknown) => {
    assertSender(event)
    const saved = savedConnection(input)
    return modelRequests.run(z.uuid().optional().parse(job), signal => loadModels(saved, signal))
  })
  async function loadModels({ connection, timeoutMilliseconds }: ReturnType<typeof savedConnection>, signal: AbortSignal) {
    const { id } = connection
    if (connection.kind === 'google-vertex' || connection.kind === 'chatgpt-subscription') return listConnectionModels(connection, {})
    const options = {
      signal, timeoutMilliseconds,
      ...(connection.proxyUrl ? { fetch: modelProxyFetch(connection.proxyUrl) } : {}),
    }
    if (connection.kind === 'opencode-go') return listConnectionModels(connection, {
      ...options,
      saveGoCatalog: (entries) => {
        const temporary = `${goCatalogFile}.pending`
        writeFileSync(temporary, JSON.stringify(entries), { mode: 0o600 })
        renameSync(temporary, goCatalogFile)
      },
    })
    const models = await listConnectionModels(connection, { ...options, ...credentials.requestOptions(connectionProvider(connection, 'models'), id) })
    signal.throwIfAborted()
    imageInputs.replace(id, models)
    return models
  }
  ipcMain.handle(chatChannels.credentialStorage, (event) => { assertSender(event); return credentialStorageIssue() })
  ipcMain.handle(chatChannels.modelOutputLimits, (event) => { assertSender(event); return modelOutputLimits })
  ipcMain.handle(chatChannels.modelCapabilities, (event, connectionId: unknown, input: unknown) => {
    assertSender(event)
    const id = connectionModelsSchema.parse(connectionId), provider = providerSchema.parse(input)
    return {
      thinking: resolveAutomaticThinkingCapability(provider),
      imageInput: resolveAutomaticImageInput(provider, imageInputs.get(id, provider.modelId)),
    }
  })
  const official = new OfficialResources()
  ipcMain.handle(desktopChannels.officialCatalog, (event, job: unknown) => {
    assertSender(event)
    return official.list(job)
  })
  ipcMain.handle(desktopChannels.officialDownload, (event, job: unknown, id: unknown, sha256: unknown) => {
    assertSender(event)
    return official.download(job, id, sha256, received => {
      if (!event.sender.isDestroyed()) event.sender.send(desktopChannels.officialProgress, job, received)
    })
  })
  ipcMain.handle(desktopChannels.officialCancel, (event, job: unknown) => { assertSender(event); official.cancel(job) })
  ipcMain.handle(chatChannels.pickEntityFile, async (event) => {
    assertSender(event)
    const result = await dialog.showOpenDialog(window, {
      title: '选择实体文件',
      properties: ['openFile'], filters: [{ name: 'ChatsuPi 实体', extensions: ['json'] }],
    })
    const [path] = result.filePaths
    if (result.canceled || !path) return null
    const info = await stat(path)
    if (!info.isFile() || !/\.json$/iu.test(path)) throw new Error('请选择实体 JSON 文件。')
    if (info.size > entityFileLimit) throw new Error('实体文件不能超过 128 MiB。')
    return { name: basename(path), bytes: await readFile(path) }
  })
  ipcMain.handle(chatChannels.pickDirectory, async (event, input: unknown) => {
    assertSender(event)
    const current = pickDirectorySchema.parse(input)
    const defaultPath = current && existsSync(current) ? current : undefined
    const result = await dialog.showOpenDialog(window, {
      title: '选择本会话工作目录',
      properties: ['openDirectory'],
      ...(defaultPath ? { defaultPath } : {}),
    })
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0]
  })
  ipcMain.handle(chatChannels.importWorldBook, (event, name: unknown, bytes: unknown) => {
    assertSender(event)
    if (typeof name !== 'string' || name.length > 260 || /[\\/]/u.test(name) || !/\.json$/iu.test(name)) throw new Error('请选择酒馆导出的 JSON 文件')
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > worldBookImportLimit) throw new Error('世界书文件不能超过 16 MiB')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new Error('世界书文件须使用 UTF-8 编码') }
    return importSillyTavernWorldBook(name, text)
  })
  ipcMain.handle(chatChannels.exportNative, async (event, input: unknown) => {
    assertSender(event)
    const batch = entityBatchExportSchema.safeParse(input)
    const request = entityExportRequestSchema.safeParse(input)
    const scene = sceneExportRequestSchema.safeParse(input)
    const shares = []
    if (batch.success || request.success || scene.success) {
      const global = store.configs.global(), catalog = registry.list()
      const titles: string[] = []
      const initial = (id: string) => {
        const items = mediaChat.initial.contents(id)
        titles.push(...items.map(s => `「${s.title}」${s.messages.length} 条消息`))
        return items
      }
      const entity = (id: string) => entityShare(mediaChat.entity(id), catalog, global, initial(id))
      if (batch.success) for (const id of batch.data.entityIds) shares.push(entity(id))
      if (request.success) shares.push(entity(request.data.entityId))
      if (scene.success) shares.push(sceneShare(mediaChat.scenes.group(scene.data.sceneId), id => mediaChat.entity(id), catalog, global, initial(scene.data.sceneId)))
      if (titles.length) {
        const choice = await dialog.showMessageBox(window, {
          type: 'question', message: `确认一并导出 ${titles.length} 个初始会话？`,
          detail: `${titles.join('、')}。\n包含保存起点时的消息（含已排除的消息）、附图与上下文设置。请确认没有私人信息。后续聊天和普通会话不会导出。`,
          buttons: ['确认导出', '取消'], defaultId: 1, cancelId: 1, noLink: true,
        })
        if (choice.response !== 0) return false
      }
    }
    const voices = new Map(shares.flatMap(share => share.privateVoices.map(v => [v.id, v.name] as const)))
    let includePrivate = false
    if (voices.size) {
      const choice = await dialog.showMessageBox(window, {
        type: 'question', message: `要一起分享 ${voices.size} 个私有音色吗？`,
        detail: `${[...voices.values()].join('、')}\n一并导出会包含这些音色的参考录音、逐字稿、服务端录音路径和参考文本或云端音色 ID。请确认你有权分享。不含私有音色时只保留引用。`,
        buttons: ['不含私有音色', '一并导出', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      })
      if (choice.response === 2) return false
      includePrivate = choice.response === 1
    }
    if (batch.success) {
      const destination = await dialog.showOpenDialog(window, { title: '选择导出位置，将新建实体文件夹（含所选资源）', properties: ['openDirectory', 'createDirectory'] })
      if (destination.canceled || !destination.filePaths[0]) return false
      const folder = await mkdtemp(join(destination.filePaths[0], 'ChatsuPi-实体-'))
      for (const [index, share] of shares.entries()) {
        try {
          const file = await share.file(images, speechStore, includePrivate)
          const name = sanitizeExportName(file.content.name)
          await writeNativeJsonFile(join(folder, `${String(index + 1).padStart(3, '0')}-${name}.json`), file, { exclusive: true })
        } catch (error) {
          throw new Error(`已导出 ${index} 个实体到 ${folder}。第 ${index + 1} 个导出失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return true
    }
    const file = shares.length ? await shares[0].file(images, speechStore, includePrivate) : nativeFileSchema.parse(input)
    const kind = file.format === 'chatsupi.scene' ? '场景' : file.format === 'chatsupi.character' ? '角色设定' : file.format === 'chatsupi.entity' ? '实体' : '预设'
    const name = sanitizeExportName(file.content.name)
    const summary = 'images' in file.content && shareSummary(file.content)
    const title = summary ? `导出${kind}（含${summary}）` : `导出${kind}`
    const result = await dialog.showSaveDialog(window, { title, defaultPath: join(app.getPath('downloads'), file.format === 'chatsupi.scene' ? `${name}.chatsupi.scene.json` : `${kind}-${name}.json`), filters: [{ name: 'ChatsuPi JSON', extensions: ['json'] }] })
    if (result.canceled || !result.filePath) return false
    await writeNativeJsonFile(result.filePath, file)
    return true
  })
  ipcMain.handle(chatChannels.importPreset, (event, name: unknown, bytes: unknown, options: unknown) => {
    assertSender(event)
    if (typeof name !== 'string' || name.length > 260 || /[\\/]/u.test(name) || !/\.json$/iu.test(name)) throw new Error('请选择酒馆导出的预设 JSON 文件')
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > presetImportLimit) throw new Error('预设文件不能超过 16 MiB')
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new Error('预设文件须使用 UTF-8 编码') }
    return importSillyTavernPreset(name, text, options === undefined ? undefined : presetImportOptionsSchema.parse(options))
  })
  ipcMain.handle(chatChannels.historyIndex, (event, input: unknown) => {
    assertSender(event)
    const query = chatHistorySchema.parse(input)
    return chat.query.historyIndex(query.sessionId, query.before)
  })
  ipcMain.handle(chatChannels.historyInput, (event, sessionId, runId) => {
    assertSender(event)
    return chat.query.historyInput(z.uuid().parse(sessionId), z.uuid().parse(runId))
  })
  ipcMain.handle(chatChannels.historyRequest, (event, sessionId, runId, sequence) => {
    assertSender(event)
    return chat.query.historyRequest(z.uuid().parse(sessionId), z.uuid().parse(runId), z.int().nonnegative().parse(sequence))
  })
  ipcMain.handle(chatChannels.history, (event, input: unknown) => {
    assertSender(event)
    const query = chatHistorySchema.parse(input)
    return chat.query.history(query.sessionId, query.before)
  })
  ipcMain.handle(chatChannels.processingDetail, (event, sessionId, runId) => { assertSender(event); return chat.processingDetail(z.uuid().parse(sessionId), z.uuid().parse(runId)) })
  ipcMain.handle(chatChannels.trialFlow, (event, id, request) => {
    assertSender(event)
    const job = z.uuid().parse(id)
    return chat.trialFlow(job, flowTrialSchema.parse(request), update => {
      if (!event.sender.isDestroyed()) event.sender.send(chatChannels.trialProgress, job, update)
    })
  })
  ipcMain.handle(chatChannels.trialProcessor, (event, id, request) => { assertSender(event); return chat.trialProcessor(z.uuid().parse(id), processingTrialSchema.parse(request)) })
  ipcMain.handle(chatChannels.cancelProcessorTrial, (event, id) => { assertSender(event); chat.cancelProcessorTrial(z.uuid().parse(id)) })
  ipcMain.handle(chatChannels.previewEntityContent, (event, raw: unknown, refs: unknown, selections: unknown) => {
    assertSender(event)
    return chat.panels.previewEntityContent(contentDraftSchema.parse(raw), z.array(contentRefSchema).parse(refs), z.array(automaticResourceSchema).max(contentKind.options.length).optional().parse(selections))
  })
  ipcMain.handle(chatChannels.statusDesignCharacters, (event) => {
    assertSender(event)
    return chat.statusDesignCharacters()
  })
  ipcMain.handle(chatChannels.cancelStatusDesign, (event, jobId: unknown) => {
    assertSender(event)
    chat.cancelStatusDesign(z.uuid().parse(jobId))
  })
  ipcMain.handle(chatChannels.designStatusPanel, (event, jobId: unknown, input: unknown) => {
    assertSender(event)
    const parsed = statusDesignRequestSchema.safeParse(input, { error: zhCN().localeError })
    if (!parsed.success) throw invalidParameters('状态面板设计参数不合法', parsed.error.issues, '面板设计')
    return chat.designStatusPanel(z.uuid().parse(jobId), parsed.data, renderPanel)
  })
  ipcMain.handle(chatChannels.previewInput, (event, input: unknown) => {
    assertSender(event)
    const parsed = chatInputPreviewSchema.safeParse(input, { error: zhCN().localeError })
    if (!parsed.success) throw invalidParameters('预览参数不合法', parsed.error.issues, '预览')
    return chat.previewInput(parsed.data)
  })
  ipcMain.handle(chatChannels.previewDraft, (event, input: unknown) => {
    assertSender(event)
    const parsed = chatInputPreviewSchema.safeParse(input, { error: zhCN().localeError })
    if (!parsed.success) throw invalidParameters('预览参数不合法', parsed.error.issues, '世界书预览')
    return chat.query.previewDraft(parsed.data)
  })
  ipcMain.handle(chatChannels.command, (event, input: unknown) => {
    assertSender(event)
    const parsed = chatCommandSchema.safeParse(input, { error: zhCN().localeError })
    if (!parsed.success) throw invalidParameters('命令参数不合法', parsed.error.issues, '命令')
    const command = parsed.data
    if (command.type === 'connection.chatgpt') {
      const { connectionId, action } = command
      const global = store.configs.global()
      const connection = global.connections.find(item => item.id === connectionId)
      if (connection?.kind !== 'chatgpt-subscription') throw new Error('请先保存 ChatGPT 订阅连接')
      if (action === 'cancel') { chatGpt.cancel(connectionId); return { kind: 'done' } }
      const storageIssue = action === 'login' && credentialStorageIssue()
      if (storageIssue) throw new Error(storageIssue)
      const operation = action === 'login' ? chatGpt.login(connection, global.operationTimeouts?.chatGptLogin) : chatGpt.disconnect(connectionId)
      return operation.then(() => ({ kind: 'done' }))
    }
    return applyCommand(command)
  })
  function applyCommand(command: ChatCommand): ReturnType<ChatService['command']> {
    if (command.type === 'entity.save') command.instances = command.instances.map(migrateContextText)
    if (command.type === 'preset.save') command.content.modules = command.content.modules.map(migrateContextText)
    validateMediaReferences(command, mediaChat, images, speechStore)
    const removedSubscriptions = command.type === 'global.save' ? store.configs.global().connections.filter((connection) =>
      connection.kind === 'chatgpt-subscription' && !command.config.connections.some(({ id }) => id === connection.id)) : []
    const result = chat.command(command)
    if (command.type === 'message.delete') speech.discard(command.sessionId, command.messageId)
    if (command.type === 'message.deleteAfter') speech.discardMissing(command.sessionId)
    if (command.type === 'message.delete' || command.type === 'message.deleteAfter') drawing.discard(command.sessionId, true)
    if (command.type === 'entity.delete' || command.type === 'scene.delete') {
      for (const id of command.confirmedSessionIds ?? []) { speech.discard(id); drawing.discard(id) }
    }
    if (command.type === 'global.save') {
      nativeTheme.themeSource = store.configs.global().appearance?.theme ?? 'light'
      updateWindowBackground()
      if (removedSubscriptions.length) return Promise.all(removedSubscriptions.map(({ id }) => chatGpt.disconnect(id))).then(() => result)
    }
    return result
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    const external = externalHttpUrl(url)
    if (external) void shell.openExternal(external).catch(() => {
      if (backgroundTest) console.error('无法打开外部链接')
      else dialog.showErrorBox('无法打开链接', '请复制链接地址后在浏览器中打开。')
    })
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  const allowsLocalFonts = (contents: WebContents | null, permission: string, details: { isMainFrame: boolean; requestingUrl?: string }): boolean =>
    permission === 'local-fonts' && contents === window.webContents && details.isMainFrame &&
    details.requestingUrl?.split('#')[0] === rendererUrl.split('#')[0]
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowsLocalFonts(contents, permission, details)))
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) => allowsLocalFonts(contents, permission, details))
  app.on('second-instance', () => {
    if (backgroundTest) return
    if (window.isMinimized()) window.restore()
    window.focus()
  })
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    modelRequests.cancelAll()
    for (const request of modelLists.values()) request.abort()
    stopRegexProcessing()
    void Promise.all([chat.shutdown(), chatGpt.shutdown(), speech.shutdown(), drawing.shutdown(), tokenizerClient.close()]).then(() => credentials.drainOAuthWrites()).then(() => { store.close(); app.quit() }).catch(() => {
      reportError('ChatsuPi 退出错误', '未能正常提交运行终态，下次启动将检查未完成运行。')
      app.exit(1)
    })
  })
  if (process.platform === 'darwin' && !backgroundTest) {
    window.on('close', (event) => {
      if (!quitting) {
        event.preventDefault()
        window.hide()
      }
    })
    app.on('activate', () => {
      if (!window.isDestroyed()) {
        window.show()
        window.focus()
      }
    })
  }
  app.on('window-all-closed', () => {
    if (backgroundTest || process.platform !== 'darwin') app.quit()
  })
  await window.loadURL(rendererUrl)
}

void bootstrap().catch((error: unknown) => {
  reportError('ChatsuPi 启动失败', `数据库、配置、迁移或窗口初始化失败。旧数据未删除。${error instanceof Error ? error.message : '请检查运行环境。'}`)
  app.exit(1)
})
