import { expect, it } from 'vitest'
import { settingsTools, type SettingsAccess } from './settings-tools'

const longText = '含有引号「"」和换行\n的世界书正文。'.repeat(8192) + '正文结束'
it.each([
  { name: '大文本字段', path: ['content'], value: longText },
  { name: '嵌套配置', path: ['worldBooks'], value: [{ id: 'book', entries: [{ content: longText }] }] },
])('一次返回$name的完整 JSON', async ({ path, value }) => {
  const access: SettingsAccess = {
    targets: () => [], read: () => value,
    readMember: () => undefined,
    createScene: () => { throw new Error('只读查询不应新建场景') },
    createSession: () => { throw new Error('只读查询不应新建会话') },
    propose: () => { throw new Error('只读查询不应修改配置') },
    sessionAction: () => { throw new Error('只读查询不应修改会话') },
  }
  const tool = settingsTools(access).find(item => item.toolId === 'read-settings')!.tool
  if (!('execute' in tool)) throw new Error('预期为只读工具')
  const result = await tool.execute('call', { scope: 'global', path, mode: 'value' }, new AbortController().signal)
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(value) }])
})
