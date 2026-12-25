import { expect, it } from 'vitest'
import { settingsTools, type SettingsAccess } from './settings-tools'

const unexpected = (): never => { throw new Error('不应调用其他设置操作') }
const access: SettingsAccess = {
  targets: () => [], readMember: () => undefined, read: unexpected,
  createScene: unexpected, createSession: unexpected, initialSession: unexpected, propose: unexpected, sessionAction: unexpected,
}

it('随机源语法与本机设置入口免审批，目录和内容按查询及全局分组授权', async () => {
  const tools = settingsTools(access)
  const read = tools.find(item => item.toolId === 'read-settings')!.tool
  const page = tools.find(item => item.toolId === 'local-settings-page')!.tool
  if (!('execute' in read) || !('execute' in page)) throw new Error('预期为只读工具')
  const path = ['randomSources']
  expect(await read.approvalPolicy!({ scope: 'global', path, mode: 'schema' })).toBe('automatic')
  for (const query of [{ path, mode: 'list' }, { path: [...path, '源ID'], mode: 'value' }]) {
    expect(await read.approvalPolicy!({ scope: 'global', ...query })).toMatchObject({ rules: [
      { range: 'resource', identity: ['global', null, query.mode, ...query.path] },
      { range: 'all', identity: ['global', null, 'randomSources'] },
    ] })
  }
  const args = { page: 'random-sources' }
  expect(await page.approvalPolicy!(args)).toBe('automatic')
  expect(await page.execute('call', args, new AbortController().signal)).toMatchObject({ details: { localPage: args.page } })
})

it('会话筛选只用于会话目录列表，不接受无效或矛盾的条件', () => {
  const read = settingsTools(access).find(item => item.toolId === 'read-settings')!
  const args = { scope: 'catalog', mode: 'list', path: ['session'], sessionFilter: { title: '第三章' } }
  for (const query of [
    { mode: 'schema' }, { mode: 'value' }, { scope: 'session' }, { path: ['entity'] }, { path: ['session', '0'] }, { target: '测试实体' },
    ...[{}, { entity: '测试实体', scene: '山房' }, { title: ' ' }, { recent: 0 }, { recentDays: -1 }].map(sessionFilter => ({ sessionFilter })),
  ]) expect(() => read.resolveTargets!({ ...args, ...query })).toThrow(/sessionFilter|不接受目标/)
})

const longText = '含有引号「"」和换行\n的世界书正文。'.repeat(8192) + '正文结束'
it.each([
  { name: '大文本字段', path: ['content'], value: longText },
  { name: '嵌套配置', path: ['worldBooks'], value: [{ id: 'book', entries: [{ content: longText }] }] },
])('一次返回$name的完整 JSON', async ({ path, value }) => {
  const tool = settingsTools({ ...access, read: () => value }).find(item => item.toolId === 'read-settings')!.tool
  if (!('execute' in tool)) throw new Error('预期为只读工具')
  const result = await tool.execute('call', { scope: 'global', path, mode: 'value' }, new AbortController().signal)
  expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(value) }])
})

it('省略 op 按 set 提议，直接传递文本和原生值，不把文本再解析为 JSON', async () => {
  const values = [longText, 'true', true, false, '0', 0, '', 'null', null, '{"n":1}', { n: 1, list: [null, false, 'true'] }, ['测试实体']]
  const edits = values.map((value, i) => ({ path: [String(i)], value }))
  const tool = settingsTools({ ...access, propose: args => {
    expect(args.edits).toStrictEqual(edits.map(edit => ({ ...edit, op: 'set' })))
    return { text: '修改预览', apply: unexpected }
  } }).find(item => item.toolId === 'edit-settings')!.tool
  if (!('prepareChange' in tool)) throw new Error('预期为写入工具')
  const proposal = await tool.prepareChange({ scope: 'global', edits })
  expect(proposal.preview.text).toBe('修改预览')
})

it.each([
  { path: ['name'] }, { path: ['instances'], op: 'append' },
  { path: ['name'], op: 'remove', value: null }, { path: ['appearance', 'avatar'], op: 'image', value: '头像' },
  { path: ['imageLibrary'], op: 'image' }, { path: ['imageLibrary'], op: 'image', value: true },
])('在选图或生成提议前指出错误的 value：%j', edit => {
  const item = settingsTools(access).find(item => item.toolId === 'edit-settings')!
  expect(() => item.resolveTargets!({ scope: 'entity', target: '测试实体', edits: [{ path: ['name'], value: '新名称' }, edit] })).toThrow('edits[1].value')
})
