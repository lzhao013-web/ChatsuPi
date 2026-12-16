export type DesktopPlatform = 'darwin' | 'win32' | 'linux'

export function detectDesktopPlatform(explicit?: string): DesktopPlatform {
  const value = explicit ?? (typeof window !== 'undefined' ? window.chatsupiDesktop?.platform : undefined)
  if (value === 'darwin' || value === 'win32' || value === 'linux') return value
  if (typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)) {
    return 'darwin'
  }
  return 'win32'
}

export function isMacPlatform(platform = detectDesktopPlatform()): boolean {
  return platform === 'darwin'
}

export function formatShortcut(keys: readonly ('mod' | 'shift' | 'alt' | string)[], platform = detectDesktopPlatform()): string {
  const mac = isMacPlatform(platform)
  const parts = keys.map((key) => {
    if (key === 'mod') return mac ? '⌘' : 'Ctrl'
    if (key === 'shift') return mac ? '⇧' : 'Shift'
    if (key === 'alt') return mac ? '⌥' : 'Alt'
    if (key === 'Enter') return mac ? '↵' : 'Enter'
    return key
  })
  return mac ? parts.join('') : parts.join('+')
}

export function hasPrimaryModifier(event: { ctrlKey: boolean; metaKey: boolean }, platform = detectDesktopPlatform()): boolean {
  return isMacPlatform(platform) ? event.metaKey || event.ctrlKey : event.ctrlKey || event.metaKey
}
