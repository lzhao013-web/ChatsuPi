import type { BrowserWindowConstructorOptions, MenuItemConstructorOptions, TitleBarOverlay } from 'electron'
import { z } from 'zod'
import type { AppMenuAction, DesktopContextMenuEntry } from '../shared/desktop'

export const INTEGRATED_TITLEBAR_ARG = '--chatsupi-integrated-titlebar'

export function titleBarOverlayOptions(isDark: boolean): TitleBarOverlay {
  return {
    color: '#00000000',
    symbolColor: isDark ? '#e7dfd3' : '#302d28',
    height: 55,
  }
}

export function usesIntegratedTitlebar(platform: NodeJS.Platform, backgroundTest: boolean): boolean {
  return !backgroundTest && (platform === 'darwin' || platform === 'win32')
}

export function desktopWindowChromeOptions(
  platform: NodeJS.Platform,
  backgroundTest: boolean,
  isDark: boolean,
): Partial<BrowserWindowConstructorOptions> {
  if (!usesIntegratedTitlebar(platform, backgroundTest)) return {}
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 20 },
    }
  }
  return {
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlayOptions(isDark),
  }
}

const contextMenuEntrySchema = z.union([
  z.object({ type: z.literal('separator') }),
  z.object({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(80),
    danger: z.boolean().optional(),
    disabled: z.boolean().optional(),
  }),
])

const contextMenuSchema = z.array(contextMenuEntrySchema).min(1).max(24)

export function parseContextMenuEntries(raw: unknown): DesktopContextMenuEntry[] {
  return contextMenuSchema.parse(raw)
}

export function awaitContextMenuSelection(
  runPopup: (handlers: { onSelect: (id: string) => void; onClose: () => void }) => void,
): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    let settled = false
    let closeTimer: ReturnType<typeof setTimeout> | null = null
    const finish = (value: string | null) => {
      if (settled) return
      settled = true
      if (closeTimer) clearTimeout(closeTimer)
      resolve(value)
    }
    runPopup({
      onSelect: (id) => finish(id),
      onClose: () => {
        // Windows/Linux 下 popup 关闭回调可能早于 item.click 派发，延后一个宏任务再兜底返回 null。
        closeTimer = setTimeout(() => finish(null), 0)
      },
    })
  })
}

export function buildApplicationMenuTemplate({
  platform,
  isPackaged,
  onAction,
}: {
  platform: NodeJS.Platform
  isPackaged: boolean
  onAction: (action: AppMenuAction) => void
}): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin'
  const actionItem = (label: string, accelerator: string, action: AppMenuAction): MenuItemConstructorOptions => ({
    label,
    accelerator,
    // 快捷键统一由页面状态机按弹窗/输入焦点上下文处理，菜单仅展示提示并支持点击触发。
    registerAccelerator: false,
    click: () => onAction(action),
  })

  const template: MenuItemConstructorOptions[] = []
  if (mac) {
    template.push({
      label: 'ChatsuPi',
      submenu: [
        { label: '关于 ChatsuPi', role: 'about' },
        { type: 'separator' },
        actionItem('设置…', 'CmdOrCtrl+,', 'open-settings'),
        { type: 'separator' },
        { label: '服务', role: 'services' },
        { type: 'separator' },
        { label: '隐藏 ChatsuPi', role: 'hide' },
        { label: '隐藏其他应用', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: '退出 ChatsuPi', role: 'quit' },
      ],
    })
  }

  template.push(
    {
      label: '文件',
      submenu: [
        actionItem('新建会话', 'CmdOrCtrl+N', 'new-session'),
        actionItem('快速切换…', 'CmdOrCtrl+K', 'quick-switcher'),
        ...(mac ? [] : [
          { type: 'separator' as const },
          actionItem('全局设置…', 'CmdOrCtrl+,', 'open-settings'),
        ]),
        { type: 'separator' },
        mac ? { label: '关闭窗口', role: 'close' } : { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
        { type: 'separator' },
        actionItem('在当前会话中查找…', 'CmdOrCtrl+F', 'find-in-session'),
      ],
    },
    {
      label: '视图',
      submenu: [
        actionItem('切换侧栏与专注模式', 'CmdOrCtrl+\\', 'toggle-navigation'),
        actionItem('沉浸阅读', 'CmdOrCtrl+Shift+L', 'toggle-immersive'),
        { type: 'separator' },
        ...(!isPackaged ? [
          { label: '重新加载', role: 'reload' as const },
          { label: '切换开发者工具', role: 'toggleDevTools' as const },
          { type: 'separator' as const },
        ] : []),
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        ...(mac ? [
          { label: '缩放', role: 'zoom' as const },
          { type: 'separator' as const },
          { label: '前置全部窗口', role: 'front' as const },
        ] : [
          { label: '关闭窗口', role: 'close' as const },
        ]),
      ],
    },
  )

  return template
}
