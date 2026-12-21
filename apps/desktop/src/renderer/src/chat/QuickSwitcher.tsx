import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookUser, Home, Layers3, Maximize, MessageSquare, PanelsTopLeft, Plus, Search, Settings, Settings2, Sparkles, UsersRound } from 'lucide-react'
import type { ChatState, SessionSummary } from '@chatsupi/core/chat-contracts'
import { DialogTheme } from '../components/ui/dialog-theme'
import { formatShortcut } from '../lib/shortcuts'
import type { NavigationItem } from './WorkspaceNavigation'
import { searchSettings, type SettingsMatch } from './settings-search'
import './quick-switcher.css'

export interface QuickSwitcherEntry {
  id: string
  group: 'session' | 'entity' | 'command'
  title: string
  subtitle?: string
  shortcut?: string
  keywords: string
  action: () => void
}

const quickSwitcherDefaultLimit = 12

export function filterQuickSwitcherEntries(entries: readonly QuickSwitcherEntry[], query: string): QuickSwitcherEntry[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) {
    // 无关键词时控制首屏条目数量；输入关键词后匹配全量对象，避免旧会话和实体被截断。
    let sessions = 0, entities = 0
    return entries.filter((entry) => {
      if (entry.group === 'session') return ++sessions <= quickSwitcherDefaultLimit
      if (entry.group === 'entity') return ++entities <= quickSwitcherDefaultLimit
      return true
    })
  }
  return entries.filter((entry) => {
    const haystack = `${entry.title} ${entry.subtitle ?? ''} ${entry.keywords}`.toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

const groupLabels: Record<QuickSwitcherEntry['group'], string> = {
  session: '会话',
  entity: '实体与场景',
  command: '常用操作',
}

export function QuickSwitcher({
  state,
  allEntities,
  onClose,
  onSelectSession,
  onSelectEntity,
  onEdit,
  onGoHome,
  onOpenSettings,
  onOpenSessionSettings,
  onCreateEntity,
  onOpenLibrary,
  onOpenPresets,
  onOpenGuide,
  onToggleContext,
  onToggleImmersive,
  onOpenFind,
}: {
  state: ChatState
  allEntities: readonly NavigationItem[]
  onClose: () => void
  onSelectSession: (session: SessionSummary) => void
  onSelectEntity: (item: NavigationItem) => void
  onEdit: (target: SettingsMatch['target']) => void
  onGoHome: () => void
  onOpenSettings: () => void
  onOpenSessionSettings: () => void
  onCreateEntity: () => void
  onOpenLibrary: () => void
  onOpenPresets: () => void
  onOpenGuide: () => void
  onToggleContext: () => void
  onToggleImmersive: () => void
  onOpenFind: () => void
}) {
  const { mode, style } = useContext(DialogTheme)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const restoreFocusRef = useRef(true)
  const listId = useId()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const entries = useMemo<QuickSwitcherEntry[]>(() => {
    const groupNames = new Map(allEntities.map((item) => [item.id, item.name]))
    const pinned = new Map(state.pinnedOwnerIds.map((id, index) => [id, index]))
    const sessions = [...state.sessions]
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
      .map<QuickSwitcherEntry>((summary) => {
        const owner = groupNames.get(summary.sceneId) ?? ''
        return {
          id: `session:${summary.id}`,
          group: 'session',
          title: summary.title,
          subtitle: owner,
          keywords: `${summary.kind === 'group' ? '多人 场景' : '单聊'} ${owner}`,
          action: () => onSelectSession(summary),
        }
      })
    const entityEntries = [...allEntities]
      .filter((item) => !('issue' in item))
      .sort((a, b) => (pinned.get(a.id) ?? pinned.size) - (pinned.get(b.id) ?? pinned.size))
      .map<QuickSwitcherEntry>((item) => ({
        id: `entity:${item.id}`,
        group: 'entity',
        title: item.name,
        subtitle: 'scene' in item ? pinned.has(item.id) ? '置顶场景' : '多人场景' : pinned.has(item.id) ? '置顶实体' : '实体',
        keywords: 'scene' in item ? '场景 多人' : '实体 角色 助手',
        action: () => onSelectEntity(item),
      }))
    const commands: QuickSwitcherEntry[] = [
      ...(state.session ? [
        {
          id: 'cmd:find',
          group: 'command' as const,
          title: '在当前会话中查找',
          shortcut: formatShortcut(['mod', 'F']),
          keywords: '搜索 查找 消息 find search',
          action: onOpenFind,
        },
        {
          id: 'cmd:session-settings',
          group: 'command' as const,
          title: '打开会话设置',
          keywords: '模型 人设 工作目录 session settings',
          action: onOpenSessionSettings,
        },
        {
          id: 'cmd:context',
          group: 'command' as const,
          title: '切换会话上下文侧栏',
          keywords: '上下文 记忆本 工具 context',
          action: onToggleContext,
        },
        {
          id: 'cmd:immersive',
          group: 'command' as const,
          title: '切换沉浸阅读',
          shortcut: formatShortcut(['mod', 'shift', 'L']),
          keywords: '沉浸 全屏 阅读 immersive',
          action: onToggleImmersive,
        },
      ] : []),
      {
        id: 'cmd:create',
        group: 'command',
        title: '新建实体',
        keywords: '创建 角色 助手 new entity',
        action: onCreateEntity,
      },
      {
        id: 'cmd:library',
        group: 'command',
        title: '打开实体库',
        keywords: '管理 批量 标签 文件夹 library',
        action: onOpenLibrary,
      },
      {
        id: 'cmd:presets',
        group: 'command',
        title: '打开预设库',
        keywords: '模板 预设 presets',
        action: onOpenPresets,
      },
      {
        id: 'cmd:guide',
        group: 'command',
        title: '打开 ChatsuPi 向导',
        keywords: '帮助 教程 配置 助手 guide',
        action: onOpenGuide,
      },
      {
        id: 'cmd:settings',
        group: 'command',
        title: '打开全局设置',
        shortcut: formatShortcut(['mod', ',']),
        keywords: '偏好 外观 模型 配置 settings',
        action: onOpenSettings,
      },
      {
        id: 'cmd:home',
        group: 'command',
        title: '回到主页',
        keywords: '工作空间 欢迎页 home',
        action: onGoHome,
      },
    ]
    return [...sessions, ...entityEntries, ...commands]
  }, [state.sessions, state.pinnedOwnerIds, state.session, allEntities, onSelectSession, onSelectEntity, onOpenFind, onOpenSessionSettings, onToggleContext, onToggleImmersive, onCreateEntity, onOpenLibrary, onOpenPresets, onOpenGuide, onOpenSettings, onGoHome])

  const filtered = useMemo(() => {
    const results = filterQuickSwitcherEntries(entries, query)
    const settings = searchSettings(state, query).map<QuickSwitcherEntry>(({ title, subtitle, target }, i) => ({
      id: `settings:${i}`, group: 'command', title, subtitle, keywords: '', action: () => onEdit(target),
    }))
    return [...results.filter(item => item.group !== 'command'), ...settings, ...results.filter(item => item.group === 'command')]
  }, [entries, query, state, onEdit])
  const boundedIndex = filtered.length ? Math.min(activeIndex, filtered.length - 1) : -1

  useLayoutEffect(() => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current!
    dialog.showModal()
    inputRef.current?.focus()
    return () => {
      dialog.close()
      if (restoreFocusRef.current && active?.isConnected && !active.matches(':disabled')) active.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    if (boundedIndex < 0) return
    dialogRef.current?.querySelector<HTMLElement>(`[data-quick-index="${boundedIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [boundedIndex])

  const runEntry = (entry: QuickSwitcherEntry) => {
    restoreFocusRef.current = false
    onClose()
    entry.action()
  }

  const iconFor = (entry: QuickSwitcherEntry) => {
    if (entry.group === 'session') return <MessageSquare size={15} aria-hidden="true" />
    if (entry.group === 'entity') return entry.subtitle === '多人场景' ? <UsersRound size={15} aria-hidden="true" /> : <BookUser size={15} aria-hidden="true" />
    if (entry.id === 'cmd:create') return <Plus size={15} aria-hidden="true" />
    if (entry.id === 'cmd:library') return <BookUser size={15} aria-hidden="true" />
    if (entry.id === 'cmd:presets') return <PanelsTopLeft size={15} aria-hidden="true" />
    if (entry.id === 'cmd:guide') return <Sparkles size={15} aria-hidden="true" />
    if (entry.id === 'cmd:settings') return <Settings2 size={15} aria-hidden="true" />
    if (entry.id.startsWith('settings:') || entry.id === 'cmd:session-settings') return <Settings size={15} aria-hidden="true" />
    if (entry.id === 'cmd:context') return <Layers3 size={15} aria-hidden="true" />
    if (entry.id === 'cmd:immersive') return <Maximize size={15} aria-hidden="true" />
    if (entry.id === 'cmd:find') return <Search size={15} aria-hidden="true" />
    return <Home size={15} aria-hidden="true" />
  }

  let lastGroup: QuickSwitcherEntry['group'] | null = null

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog quick-switcher-dialog"
      data-theme={mode}
      style={style}
      aria-label="快速切换会话、实体与操作"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="quick-switcher-search">
        <Search size={17} aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={boundedIndex >= 0 ? `${listId}-${boundedIndex}` : undefined}
          placeholder="搜索会话、实体、场景或操作…"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActiveIndex(0) }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              if (filtered.length) setActiveIndex((current) => (current + 1) % filtered.length)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              if (filtered.length) setActiveIndex((current) => (current - 1 + filtered.length) % filtered.length)
            } else if (event.key === 'Home') {
              event.preventDefault()
              setActiveIndex(0)
            } else if (event.key === 'End') {
              event.preventDefault()
              if (filtered.length) setActiveIndex(filtered.length - 1)
            } else if (event.key === 'Enter' && boundedIndex >= 0) {
              event.preventDefault()
              runEntry(filtered[boundedIndex])
            }
          }}
        />
        <kbd className="quick-switcher-kbd">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="匹配结果" className="quick-switcher-list">
        {filtered.length === 0 ? (
          <p className="quick-switcher-empty">没有匹配的会话、实体或操作。</p>
        ) : filtered.map((entry, index) => {
          const showHeading = entry.group !== lastGroup
          lastGroup = entry.group
          const active = index === boundedIndex
          return <div key={entry.id}>
            {showHeading && <div className="quick-switcher-group">{groupLabels[entry.group]}</div>}
            <button
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={active}
              data-quick-index={index}
              className={`quick-switcher-item ${active ? 'is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => runEntry(entry)}
            >
              <span className="quick-switcher-icon">{iconFor(entry)}</span>
              <span className="quick-switcher-title truncate">{entry.title}</span>
              {entry.subtitle && <span className="quick-switcher-subtitle truncate">{entry.subtitle}</span>}
              {entry.shortcut && <kbd className="quick-switcher-kbd">{entry.shortcut}</kbd>}
            </button>
          </div>
        })}
      </div>
      <footer className="quick-switcher-footer">
        <span><kbd className="quick-switcher-kbd">↑↓</kbd> 选择</span>
        <span><kbd className="quick-switcher-kbd">↵</kbd> 打开</span>
        <span><kbd className="quick-switcher-kbd">{formatShortcut(['mod', 'K'])}</kbd> 切换</span>
      </footer>
    </dialog>
  )
}
