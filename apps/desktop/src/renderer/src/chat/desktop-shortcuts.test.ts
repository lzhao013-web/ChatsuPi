import { describe, expect, it } from 'vitest'
import { formatShortcut } from '../lib/shortcuts'
import { filterQuickSwitcherEntries, type QuickSwitcherEntry } from './QuickSwitcher'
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
