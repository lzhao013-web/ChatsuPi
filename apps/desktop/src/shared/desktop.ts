export type DesktopPlatform = 'darwin' | 'win32' | 'linux'

export type AppMenuAction =
  | 'open-settings'
  | 'new-session'
  | 'quick-switcher'
  | 'find-in-session'
  | 'toggle-navigation'
  | 'toggle-immersive'

export interface DesktopContextMenuItem {
  id: string
  label: string
  danger?: boolean
  disabled?: boolean
}

export type DesktopContextMenuEntry = DesktopContextMenuItem | { type: 'separator' }

export interface DesktopApi {
  readonly platform: DesktopPlatform
  readonly integratedTitlebar: boolean
  onMenuAction: (callback: (action: AppMenuAction) => void) => () => void
  showContextMenu: (entries: readonly DesktopContextMenuEntry[]) => Promise<string | null>
  setTitlebarTheme: (theme: 'light' | 'dark') => void
}
