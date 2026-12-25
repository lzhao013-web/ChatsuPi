import { describe, expect, it } from 'vitest'
import { formatShortcut } from '../lib/shortcuts'
import { filterQuickSwitcherEntries, type QuickSwitcherEntry } from './QuickSwitcher'
import { matchNavigationItem } from './WorkspaceNavigation'
import { matchSessionMessages } from './SessionFindBar'

describe('平台快捷键与快捷定位工具', () => {
  it('按操作系统格式化快捷键提示', () => {
    expect(formatShortcut(['mod', 'K'], 'darwin')).toBe('⌘K')
    expect(formatShortcut(['mod', 'shift', 'L'], 'darwin')).toBe('⌘⇧L')
    expect(formatShortcut(['mod', ','], 'darwin')).toBe('⌘,')
    expect(formatShortcut(['mod', 'K'], 'win32')).toBe('Ctrl+K')
    expect(formatShortcut(['mod', 'shift', 'L'], 'win32')).toBe('Ctrl+Shift+L')
    expect(formatShortcut(['mod', '\\'], 'linux')).toBe('Ctrl+\\')
  })

  it('快速切换支持按多关键词匹配标题、副标题与关键字', () => {
    const noop = () => {}
    const entries: QuickSwitcherEntry[] = [
      { id: 's1', group: 'session', title: '湖边散步计划', subtitle: '旅行搭档', keywords: '单聊 旅行搭档', action: noop },
      { id: 'e1', group: 'entity', title: '小说审稿助手', subtitle: '置顶实体', keywords: '实体 助手', action: noop },
      { id: 'c1', group: 'command', title: '打开全局设置', shortcut: 'Ctrl+,', keywords: '偏好 外观 settings', action: noop },
    ]
    expect(filterQuickSwitcherEntries(entries, '')).toHaveLength(3)
    expect(filterQuickSwitcherEntries(entries, '旅行 散步').map((item) => item.id)).toEqual(['s1'])
    expect(filterQuickSwitcherEntries(entries, 'SETTINGS').map((item) => item.id)).toEqual(['c1'])
    expect(filterQuickSwitcherEntries(entries, '不存在的词')).toEqual([])
  })

  it('快速切换无关键词时各限 12 条，有关键词时可检索全量会话与实体', () => {
    const noop = () => {}
    const sessions: QuickSwitcherEntry[] = Array.from({ length: 15 }, (_, index) => ({
      id: `s${index}`, group: 'session', title: index === 14 ? '隐藏的旧档案' : `会话 ${index}`, keywords: '单聊', action: noop,
    }))
    const entities: QuickSwitcherEntry[] = Array.from({ length: 14 }, (_, index) => ({
      id: `e${index}`, group: 'entity', title: index === 13 ? '远古角色' : `角色 ${index}`, keywords: '实体', action: noop,
    }))
    const commands: QuickSwitcherEntry[] = [{ id: 'c1', group: 'command', title: '设置', keywords: '', action: noop }]
    const all = [...sessions, ...entities, ...commands]
    expect(filterQuickSwitcherEntries(all, '')).toHaveLength(25)
    expect(filterQuickSwitcherEntries(all, '旧档案').map((item) => item.id)).toEqual(['s14'])
    expect(filterQuickSwitcherEntries(all, '远古角色').map((item) => item.id)).toEqual(['e13'])
  })

  it('侧栏搜索支持匹配会话标题并返回命中的会话集合', () => {
    const item = { id: 'e1', name: '助手', issue: '测试占位' } as Parameters<typeof matchNavigationItem>[0]
    const sessions = [
      { id: 's1', title: '雨夜车站对话' },
      { id: 's2', title: '代码评审笔记' },
    ]
    const names = new Map<string, string>([['e1', '助手']])
    expect(matchNavigationItem(item, sessions, names, [])).toEqual({ matched: true, matchedSessionIds: null })
    expect(matchNavigationItem(item, sessions, names, ['助手'])).toEqual({ matched: true, matchedSessionIds: null })
    const byTitle = matchNavigationItem(item, sessions, names, ['车站'])
    expect(byTitle.matched).toBe(true)
    expect([...byTitle.matchedSessionIds ?? []]).toEqual(['s1'])
    expect(matchNavigationItem(item, sessions, names, ['助手', '评审']).matchedSessionIds).toEqual(new Set(['s2']))
    expect(matchNavigationItem(item, sessions, names, ['完全不存在']).matched).toBe(false)
  })

  it('会话内消息查找按大小写不敏感匹配正文', () => {
    const messages = [
      { id: 'm1', text: '准备在渡口核实今晚水位。' },
      { id: 'm2', text: '收到，我会带上 TypeScript 文档。' },
      { id: 'm3', text: 'typescript 类型检查全部通过。' },
    ]
    expect(matchSessionMessages(messages, '   ')).toEqual([])
    expect(matchSessionMessages(messages, '水位')).toEqual(['m1'])
    expect(matchSessionMessages(messages, 'TYPESCRIPT')).toEqual(['m2', 'm3'])
  })
})
