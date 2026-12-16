import { describe, expect, it, vi } from 'vitest'
import {
  awaitContextMenuSelection,
  buildApplicationMenuTemplate,
  desktopWindowChromeOptions,
  parseContextMenuEntries,
  titleBarOverlayOptions,
  usesIntegratedTitlebar,
} from './app-menu'

describe('桌面窗口融合与原生菜单配置', () => {
  it('按平台和后台测试模式返回正确的窗口标题栏配置', () => {
    expect(usesIntegratedTitlebar('darwin', false)).toBe(true)
    expect(usesIntegratedTitlebar('win32', false)).toBe(true)
    expect(usesIntegratedTitlebar('linux', false)).toBe(false)
    expect(usesIntegratedTitlebar('darwin', true)).toBe(false)
    expect(usesIntegratedTitlebar('win32', true)).toBe(false)

    expect(desktopWindowChromeOptions('darwin', false, false)).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 20 },
    })
    expect(desktopWindowChromeOptions('win32', false, false)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlayOptions(false),
    })
    expect(desktopWindowChromeOptions('win32', false, true)).toEqual({
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#e7dfd3', height: 55 },
    })
    expect(desktopWindowChromeOptions('win32', true, false)).toEqual({})
    expect(desktopWindowChromeOptions('linux', false, false)).toEqual({})
  })

  it('构建平台化应用菜单且点击菜单项触发对应业务动作', () => {
    const actions: string[] = []
    const macMenu = buildApplicationMenuTemplate({
      platform: 'darwin',
      isPackaged: true,
      onAction: (action) => actions.push(action),
    })
    expect(macMenu.map((item) => item.label)).toEqual(['ChatsuPi', '文件', '编辑', '视图', '窗口'])

    const appSubmenu = macMenu[0].submenu as Electron.MenuItemConstructorOptions[]
    const settingsItem = appSubmenu.find((item) => item.label === '设置…')!
    expect(settingsItem.accelerator).toBe('CmdOrCtrl+,')
    expect(settingsItem.registerAccelerator).toBe(false)
    settingsItem.click?.(undefined as never, undefined as never, undefined as never)
    expect(actions).toEqual(['open-settings'])

    const winMenu = buildApplicationMenuTemplate({
      platform: 'win32',
      isPackaged: false,
      onAction: vi.fn(),
    })
    expect(winMenu.map((item) => item.label)).toEqual(['文件', '编辑', '视图', '窗口'])
    const fileSubmenu = winMenu[0].submenu as Electron.MenuItemConstructorOptions[]
    expect(fileSubmenu.some((item) => item.label === '全局设置…')).toBe(true)
    const viewSubmenu = winMenu[2].submenu as Electron.MenuItemConstructorOptions[]
    expect(viewSubmenu.some((item) => item.role === 'toggleDevTools')).toBe(true)
  })

  it('严格校验右键上下文菜单项结构并拒绝异常输入', () => {
    const parsed = parseContextMenuEntries([
      { id: 'rename', label: '重命名会话' },
      { type: 'separator' },
      { id: 'delete', label: '删除会话', danger: true, disabled: false },
    ])
    expect(parsed).toHaveLength(3)
    expect(() => parseContextMenuEntries([])).toThrow()
    expect(() => parseContextMenuEntries([{ id: '', label: '空 ID' }])).toThrow()
    expect(() => parseContextMenuEntries(Array.from({ length: 25 }, (_, i) => ({ id: `a${i}`, label: `项 ${i}` })))).toThrow()
  })

  it('右键菜单在关闭回调早于点击回调触发时仍正确返回选中动作', async () => {
    await expect(awaitContextMenuSelection(({ onSelect, onClose }) => {
      onClose()
      queueMicrotask(() => onSelect('rename'))
    })).resolves.toBe('rename')

    await expect(awaitContextMenuSelection(({ onSelect, onClose }) => {
      onSelect('delete')
      onClose()
    })).resolves.toBe('delete')

    await expect(awaitContextMenuSelection(({ onClose }) => {
      onClose()
    })).resolves.toBeNull()
  })
})
