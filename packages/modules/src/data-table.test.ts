import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { createHarness } from '../../core/test-fixtures/chat-service'
import { assistant, responseStream } from '../../core/test-fixtures/pi'
import type { TableConfig } from '@chatsupi/core/data-table'
import { dataTable } from './data-table'
import { statusPanel } from './status-panel'
import { processingModule } from './processing'

async function setup(scope: TableConfig['scope'] = 'session', initial: TableConfig['initial'] = [{ name: '药水', quantity: 5 }]) {
  const h = await createHarness(),
    { service, registry, sessionId } = h
  registry.register(dataTable)
  const config = structuredClone(dataTable.editor.starts![1].config) as TableConfig
  config.scope = scope
  config.initial = initial
  const instanceId = randomUUID()
  const instance = { instanceId, name: '背包', moduleId: dataTable.moduleId, configVersion: 1, enabled: true, config }
  const entity = (await service.load(sessionId)).currentEntity!
  async function save() {
    const current = (await service.load(null)).entities.find(e => e.id === entity.id)!
    await service.command({
      type: 'entity.save',
      ...current,
      instances: [...entity.instances, instance],
      confirmedRemovedIds: [],
      confirmedSessionIds: [],
    })
  }
  const target = async (id = sessionId) => ({ sessionId: id, version: (await service.load(id)).session!.version })
  await save()
  await service.command({ type: 'module.include', ...(await target()), instanceId })
  const page = async (id = sessionId) => {
    const r = await service.command({ type: 'table.page', ...(await target(id)), instanceId, offset: 0, archived: false, search: '' })
    if (r.kind !== 'table') throw new Error('未读到数据表')
    return r.page
  }
  const enable = async () => {
    for (const a of [...config.actions, ...config.views]) a.model = true
    await save()
  }
  async function generate(args: Record<string, unknown>[], answer: string, operation: 'send' | 'regenerate' | 'continue' = 'send') {
    let first = true
    h.setStream(() => {
      const msg = assistant(answer)
      if (first && args.length) {
        msg.content = args.map((a, i) => ({
          type: 'toolCall',
          id: 'call-' + i,
          name: 'view' in a ? 'data_query' : 'data_act',
          arguments: { table: instanceId, ...a },
        }))
        msg.stopReason = 'toolUse'
      } else if (answer === 'error') msg.stopReason = 'error'
      first = false
      return responseStream(msg)
    })
    const messageId = (await service.load(sessionId)).session!.messages.at(-1)?.id ?? ''
    const start = await service.command(
      operation === 'send' ? { type: operation, ...(await target()), text: '整理背包' } : { type: operation, ...(await target()), messageId }
    )
    if (start.kind !== 'run') throw new Error('未启动')
    const state = await h.waitRun(start.id)
    return { id: start.id, message: state.session!.messages.at(-1)!, calls: state.toolCalls.filter(c => c.runId === start.id) }
  }
  const switchTo = async (messageId: string, runId: string) =>
    service.command({ type: 'message.version', ...(await target()), messageId, runId })
  return { ...h, instanceId, config, instance, page, target, enable, generate, switchTo, save }
}

it('一万条库存只向模型返回总量，记录数量不改变工具目录和首次请求', async () => {
  const records = Array.from({ length: 10000 }, (_, i) => ({ name: `库房藏品-${i}`, quantity: 2 }))
  const { service, config, sessionId, page, generate, capturedInputs, save, target, waitRun } = await setup('session', records)
  // 清空配置里的种子，让另一个会话以空表开始。第一个会话已有的记录应继续保留。
  config.initial = []
  config.views.find(v => v.id === 'stock')!.model = true
  await save()
  const loaded = await service.load(sessionId)
  const empty = await service.command({ type: 'session.create', entityId: loaded.currentEntity!.id })
  if (empty.kind !== 'session') throw new Error('未创建空表会话')
  expect(await page(empty.id)).toMatchObject({ total: 0, rows: [] })
  const full = await page()
  expect(full.total).toBe(10000)
  expect(full.rows).toHaveLength(20)
  const other = await service.load(empty.id)
  const directory = (tools: typeof loaded.tools) => tools.find(t => t.name === 'data_query')!.description
  expect(directory(loaded.tools)).toBe(directory(other.tools))
  expect(JSON.stringify(loaded.preview)).not.toContain('库房藏品')
  const baseline = await service.command({ type: 'send', ...(await target(empty.id)), text: '整理背包' })
  if (baseline.kind !== 'run') throw new Error('未启动空表会话')
  await waitRun(baseline.id, empty.id)
  const first = capturedInputs.length
  const result = await generate([{ view: 'stock' }], '查询完毕')
  expect(Buffer.byteLength(capturedInputs[first])).toBe(Buffer.byteLength(capturedInputs[0]))
  expect(JSON.parse(JSON.parse(result.calls[0].result).content[0].text)).toEqual({ kind: 'number', value: 20000 })
  expect(capturedInputs.join('')).not.toContain('库房藏品')
  expect(capturedInputs.at(-1)).toContain('20000')
})

it('数据表默认不发送记录，独立登记在失败后保留，随回复变更仅在采用时生效', async () => {
  const { service, sessionId, page, enable, generate } = await setup()
  const state = await service.load(sessionId)
  expect(state.tools.some(t => t.name.startsWith('data_'))).toBe(false)
  expect(JSON.stringify(state.preview)).not.toContain('药水')
  await enable()
  const { id, revision } = (await page()).rows[0]
  const failed = await generate(
    [{ action: 'use', id, revision, values: { quantity: 2 } }, { action: 'new', values: { name: '钥匙', quantity: 1 } }, { view: 'records' }],
    'error'
  )
  expect(failed.calls.map(c => c.status)).toEqual(['succeeded', 'succeeded', 'succeeded'])
  expect(failed.calls.at(-1)?.result).toContain('钥匙')
  expect((await page()).rows.map(r => r.values)).toEqual([{ name: '药水', quantity: 3 }])
  const duplicate = await generate([{ action: 'use', id, revision, values: { quantity: 2 } }], '未修改')
  expect(duplicate.calls[0].status).not.toBe('succeeded')
  expect((await page()).rows[0].values.quantity).toBe(3)
})

it('重新生成从原起点读表，失败不撤旧版，续写、改选、删除及分叉跟随真实版本', async () => {
  const { service, page, target, enable, generate, switchTo } = await setup()
  await enable()
  const original = (await page()).rows[0]
  const add = (quantity: number, row = original) => ({ action: 'add', id: row.id, revision: row.revision, values: { quantity } })
  const a = await generate([add(2)], '补充两瓶')
  expect((await page()).rows[0].values.quantity).toBe(7)
  await generate([add(3)], 'error', 'regenerate')
  expect((await page()).rows[0].values.quantity).toBe(7)
  const b = await generate([{ view: 'records' }, add(4)], '补充四瓶', 'regenerate')
  expect(JSON.parse(JSON.parse(b.calls[0].result).content[0].text).rows[0].values.quantity).toBe(5)
  expect((await page()).rows[0].values.quantity).toBe(9)
  const c = await generate([add(1, (await page()).rows[0])], '再加一瓶', 'continue')
  expect((await page()).rows[0].values.quantity).toBe(10)
  await switchTo(a.message.id, a.id)
  expect((await page()).rows[0].values.quantity).toBe(7)
  await switchTo(a.message.id, c.id)
  const copy = await service.command({ type: 'session.fork', ...(await target()), messageId: a.message.id })
  if (copy.kind !== 'session') throw new Error('分叉失败')
  await service.command({ type: 'message.delete', ...(await target()), messageId: a.message.id })
  expect((await page()).rows[0].values.quantity).toBe(5)
  expect((await page(copy.id)).rows[0].values.quantity).toBe(10)
})

it('实体共享表检查修订，旧版本不能覆盖后来手动改回相同值的记录', async () => {
  const { service, page, target, enable, generate, instanceId, sessionId } = await setup('entity')
  await enable()
  const { id, revision } = (await page()).rows[0]
  await generate([{ action: 'add', id, revision, values: { quantity: 2 } }], '补充两瓶')
  const second = await service.command({ type: 'session.create', entityId: (await service.load(sessionId)).currentEntity!.id })
  if (second.kind !== 'session') throw new Error('会话创建失败')
  const save = async (quantity: number, rev: number) =>
    service.command({
      type: 'table.save',
      ...(await target(second.id)),
      instanceId,
      rowId: id,
      revision: rev,
      values: { name: '药水', quantity },
      archived: false,
    })
  const rev = (await page()).revision
  await save(3, rev)
  await expect(save(1, rev)).rejects.toThrow(/已更新/)
  await save(7, (await page()).revision)
  await generate([], '没有补充', 'regenerate')
  expect((await page()).rows[0].values.quantity).toBe(7)
})

it('断点预览不落表，续跑只提交一次并跟随采用的回复删除', async () => {
  const { service, sessionId, page, enable, generate, target, setStream, waitRun } = await setup()
  await enable()
  const failed = await generate([{ action: 'new', values: { name: '铁钥匙', quantity: 1 } }], 'error')
  expect((await page()).total).toBe(1)
  const resume = { type: 'resume' as const, ...(await target()), runId: failed.id }
  expect((await service.previewInput(resume)).ok).toBe(true)
  expect((await page()).total).toBe(1)
  setStream(() => responseStream(assistant('拿到了钥匙')))
  const result = await service.command(resume)
  if (result.kind !== 'run') throw new Error('没有续跑')
  const done = await waitRun(result.id)
  const [user, reply] = done.session!.messages
  expect(done.tableWriteMessageIds).toEqual([reply.id])
  expect((await page()).total).toBe(2)
  await service.command({ type: 'message.delete', ...(await target()), messageId: user.id })
  expect((await page()).total).toBe(2)
  await service.command({ type: 'message.delete', ...(await target()), messageId: reply.id })
  expect((await page()).total).toBe(1)
  expect((await service.load(sessionId)).tableWriteMessageIds).toEqual([])
})

it('删除同一轮的用户消息保留回复写入，删除后续消息逆序撤出多轮变更', async () => {
  const { service, sessionId, page, enable, generate, target } = await setup()
  await enable()
  async function add() {
    const { id, revision } = (await page()).rows[0]
    return generate([{ action: 'add', id, revision, values: { quantity: 2 } }], '已补充')
  }
  const first = await add()
  const user = (await service.load(sessionId)).session!.messages[0]
  await service.command({ type: 'message.delete', ...(await target()), messageId: user.id })
  expect((await page()).rows[0].values.quantity).toBe(7)
  await add()
  await add()
  expect((await page()).rows[0].values.quantity).toBe(11)
  await service.command({ type: 'message.deleteAfter', ...(await target()), messageId: first.message.id })
  expect((await page()).rows[0].values.quantity).toBe(7)
})

it('仅限本机的视图不会传给定稿模型，定稿失败后采用原答才提交，不重跑模型', async () => {
  const { registry, service, sessionId, enable, generate, target, instanceId, page, capturedInputs, waitRun } = await setup()
  await enable()
  registry.register(processingModule)
  const editor = processingModule.editor.fields[0]
  if (editor.kind !== 'processor') throw new Error('缺少处理模板')
  const flow = structuredClone(editor.flows.find(f => f.name === '回复润色')!.flow)
  flow.after[0].step.contentInputs = [{ source: { $instance: instanceId }, key: 'items' }]
  const entity = (await service.load(sessionId)).currentEntity!
  const polish = {
    instanceId: randomUUID(),
    moduleId: processingModule.moduleId,
    configVersion: processingModule.configVersion,
    enabled: true,
    name: '定稿',
    config: { flow },
  }
  await service.command({
    type: 'entity.save',
    ...entity,
    instances: [...entity.instances, polish],
    confirmedRemovedIds: [],
    confirmedSessionIds: [],
  })
  await service.command({ type: 'module.include', ...(await target()), instanceId: polish.instanceId })
  const failed = await generate([{ action: 'new', values: { name: '地图', quantity: 1 } }], '已经获得地图')
  expect((await service.load(sessionId)).executions.at(-1)?.processing?.recovery).toBe('draft')
  expect((await page()).total).toBe(1)
  expect(capturedInputs.join('')).not.toContain('药水')
  const requests = capturedInputs.length
  await service.command({ type: 'processing.recover', ...(await target()), runId: failed.id, action: 'adopt' })
  const adopted = await waitRun(failed.id)
  expect(adopted.session!.messages.at(-1)?.text).toBe('已经获得地图')
  expect((await page()).total).toBe(2)
  expect(capturedInputs).toHaveLength(requests)
})

it('等待授权时另一会话可修改共享记录，旧修订不会导致二次扣减', async () => {
  const { service, sessionId, instanceId, page, target, enable, setStream, waitRun } = await setup('entity')
  await enable()
  const entityId = (await service.load(sessionId)).currentEntity!.id
  const second = await service.command({ type: 'session.create', entityId })
  if (second.kind !== 'session') throw new Error('会话创建失败')
  const snapshot = await page(),
    { id, revision } = snapshot.rows[0]
  let pending = true
  setStream(() => {
    if (!pending) return responseStream(assistant('未扣减'))
    pending = false
    const msg = assistant('')
    msg.content = [
      {
        type: 'toolCall',
        id: 'spend',
        name: 'data_act',
        arguments: { table: instanceId, action: 'use', id, revision, values: { quantity: 5 } },
      },
    ]
    msg.stopReason = 'toolUse'
    return responseStream(msg)
  })
  const run = await service.command({ type: 'generate', ...(await target()) })
  if (run.kind !== 'run') throw new Error('未开始运行')
  await expect.poll(async () => (await service.load(sessionId)).toolCalls.at(-1)?.approval?.notice).toContain('立即登记')
  await service.command({
    type: 'table.save',
    ...(await target(second.id)),
    instanceId,
    rowId: id,
    revision: snapshot.revision,
    values: { name: '药水', quantity: 0 },
    archived: false,
  })
  const done = await waitRun(run.id)
  expect(done.toolCalls.at(-1)?.result).toContain('version_conflict')
  expect((await page()).rows[0].values.quantity).toBe(0)
})

it('续写后的分叉保留原答之后的手动修改，删除回复也不撤销它', async () => {
  const { service, page, target, enable, generate, instanceId } = await setup()
  await enable()
  const { id, revision } = (await page()).rows[0]
  const reply = await generate([{ action: 'add', id, revision, values: { quantity: 2 } }], '补充两瓶')
  await service.command({
    type: 'table.save',
    ...(await target()),
    instanceId,
    rowId: id,
    revision: (await page()).revision,
    values: { name: '药水', quantity: 1 },
    archived: false,
  })
  await generate([], '继续前进', 'continue')
  const fork = await service.command({ type: 'session.fork', ...(await target()), messageId: reply.message.id })
  if (fork.kind !== 'session') throw new Error('分叉失败')
  expect((await page(fork.id)).rows[0].values.quantity).toBe(1)
  await service.command({ type: 'message.delete', ...(await target()), messageId: reply.message.id })
  expect((await page()).rows[0].values.quantity).toBe(1)
})

it('记录视图限制返回列和筛选范围，旧游标不能跳过新记录，聚合按全部匹配项计算', async () => {
  const { config, enable, generate, page, target, service, instanceId } = await setup()
  Object.assign(config.views[0], { fields: ['quantity'], limit: 1, order: 'quantity' })
  await enable()
  const insert = async (name: string, quantity: number) =>
    service.command({
      type: 'table.save',
      ...(await target()),
      instanceId,
      revision: (await page()).revision,
      values: { name, quantity },
      archived: false,
    })
  await insert('隐去名称', 1)
  const first = await generate([{ view: 'records' }, { view: 'stock' }, { view: 'records', filter: { name: '药水' } }], '检查库存')
  const parse = (result: string) => JSON.parse(JSON.parse(result).content[0].text)
  const { rows, next } = parse(first.calls[0].result)
  expect(rows).toHaveLength(1)
  expect(rows[0].values).toEqual({ quantity: 1 })
  expect(parse(first.calls[1].result)).toEqual({ kind: 'number', value: 6 })
  expect(first.calls[2].result).toContain('只能按已开放字段')
  const second = await generate([{ view: 'records', cursor: next }], '第二页')
  expect(parse(second.calls[0].result)).toMatchObject({ rows: [{ values: { quantity: 5 } }], next: null })
  await insert('又一条', 3)
  const expired = await generate([{ view: 'records', cursor: next }], '重新检查')
  expect(expired.calls[0].result).toContain('从第一页重新查询')
})

it('场景导入重映射开放名单，同名个人表按成员隔离，共用表跨会话更新只读面板', async () => {
  const { service, registry, capturedInputs } = await createHarness()
  registry.register(dataTable)
  registry.register(statusPanel)
  const a = randomUUID(),
    b = randomUUID(),
    styleId = randomUUID(),
    tableId = randomUUID()
  const global = (await service.load(null)).global
  await service.command({
    type: 'global.save',
    config: {
      ...global,
      statusPanels: [
        {
          id: randomUUID(),
          fields: [],
          styles: [
            {
              id: styleId,
              name: '委托概况',
              html: '<panel-content slot="n" type="number" label="在办数"></panel-content><panel-content slot="due" type="list" label="近期"></panel-content><panel-content slot="orders" type="rows" label="订单"></panel-content>',
            },
          ],
        },
      ],
    },
  })
  const config = structuredClone(dataTable.editor.starts![2].config) as TableConfig
  config.scope = 'scene'
  config.initial = [{ number: 'A1', name: '巡查', day: 7, status: '执行中', result: '未公开细节' }]
  config.views[0].fields = ['number', 'name']
  Object.assign(config.views[0], { members: [a], model: true, publish: true })
  Object.assign(config.actions[1], { members: [a], model: true })
  const source = { $instance: tableId }
  const common = { instanceId: tableId, moduleId: dataTable.moduleId, name: '委托簿', enabled: true, configVersion: 1, config }
  const personal = { ...common, instanceId: randomUUID(), config: { ...config, scope: 'member' as const, actions: [], views: [] } }
  const panel = {
    instanceId: randomUUID(),
    moduleId: statusPanel.moduleId,
    name: '面板',
    enabled: true,
    configVersion: statusPanel.configVersion,
    config: {
      ...statusPanel.defaultConfig,
      styleId,
      contentBindings: { n: { source, key: 'active' }, due: { source: { ...source }, key: 'due' }, orders: { source: { ...source }, key: 'records' } },
    },
  }
  const preview = (sceneMemberId: string) => service.panels.previewEntityContent(
    { name: '绑定预览', sceneMemberId, instances: [common] }, [panel.config.contentBindings.orders])
  const projected = { kind: 'rows', value: { columns: ['编号', '名称'], rows: [['A1', '巡查']], total: 1 } }
  expect(Object.values(preview(a).values)).toEqual([projected])
  expect(preview(b).items.some(item => item.ref.key === 'records')).toBe(false)
  expect(Object.values(preview(b).values)[0]).toHaveProperty('issue')
  const scene = await service.command({
    type: 'scene.import',
    file: {
      format: 'chatsupi.scene',
      version: 1,
      content: {
        name: '办公室',
        background: '',
        images: {},
        members: [
          { id: a, name: '甲', instances: [] },
          { id: b, name: '乙', instances: [] },
        ],
        options: { instances: [common, personal, panel] },
      },
    },
  })
  if (scene.kind !== 'session') throw new Error('未导入场景')
  const first = await service.load(scene.id)
  const [alice, bob] = first.session!.scene!.memberIds
  const [shared, local] = first.currentEntity!.instances
  expect(first.tools.filter(t => t.name.startsWith('data_')).map(t => t.name)).toEqual(['data_query', 'data_act'])
  expect(JSON.stringify(first.tools)).not.toContain('未公开细节')
  expect(first.tools.find(t => t.name === 'data_query')!.description).not.toContain('行动结果')
  expect(first.statusPanel!.content!.orders).toEqual(projected)
  expect(first.statusPanel!.content).toMatchObject({ n: { value: 1 }, due: { value: ['A1 · 巡查 · 7'] } })
  const other = await service.command({ type: 'scene.session', sceneId: scene.sceneId! })
  if (other.kind !== 'session') throw new Error('未创建场景会话')
  const target = (sessionId: string) => ({ sessionId, version: service.query.settingsSession(sessionId).version })
  const rows = async (instanceId: string, memberId: string, sessionId = other.id) => {
    const page = await service.command({
      type: 'table.page',
      ...target(sessionId),
      memberId,
      instanceId,
      search: '',
      archived: false,
      offset: 0,
    })
    if (page.kind !== 'table') throw new Error('未返回记录')
    return page.page
  }
  for (const t of [shared, local]) {
    const { revision, rows: items } = await rows(t.instanceId, alice)
    await service.command({
      type: 'table.save',
      ...target(other.id),
      memberId: alice,
      instanceId: t.instanceId,
      rowId: items[0].id,
      revision,
      archived: false,
      values: { ...items[0].values, status: '待验收' },
    })
  }
  await service.command({ type: 'session.speaker', ...target(scene.id), speakerId: bob })
  const after = await service.load(scene.id)
  expect(after.tools.some(t => t.name.startsWith('data_'))).toBe(false)
  expect(after.statusPanel!.content!.orders).toHaveProperty('issue')
  expect(after.statusPanel!.content).toMatchObject({ n: { value: 0 }, due: { value: [] } })
  expect((await rows(shared.instanceId, bob, scene.id)).rows[0].values.status).toBe('待验收')
  expect((await rows(local.instanceId, bob, scene.id)).rows[0].values.status).toBe('执行中')
  expect((await rows(local.instanceId, alice, scene.id)).rows[0].values.status).toBe('待验收')
  expect(capturedInputs).toEqual([])
})
