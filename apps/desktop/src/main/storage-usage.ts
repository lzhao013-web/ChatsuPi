import { ChatStore } from '@chatsupi/core/chat-store'
import { appearanceImageIds, imageAssetIdSchema } from '@chatsupi/core/appearance'
import { lstat, readdir } from 'node:fs/promises'
import { lstatSync, statfsSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type Database from 'better-sqlite3'
import type { StorageDirectory, StorageUsage, UsageCategory, UsageItem } from '@chatsupi/core/chat-contracts'
import type { ConfigFiles } from '@chatsupi/core/config-files'
import type { StoragePaths } from '@chatsupi/core/paths'
import { tokenizerCacheNames } from './tokenizer-assets'
import type { DrawingRecord } from '@chatsupi/core/illustration-store'

const orphanImageGraceMs = 10 * 60 * 1000
const minCompactableBytes = 1024 * 1024

function collectImageReferences(db: Database.Database, configs: ConfigFiles) {
  const global = configs.global()
  const imageLabels = new Map<string, string[]>()
  const names = new Map<string, string>()
  function reference(id: string | null | undefined, label: string) {
    if (id) imageLabels.set(id.toLowerCase(), [...imageLabels.get(id.toLowerCase()) ?? [], label])
  }
  reference(global.appearance?.background, '应用背景')
  for (const scene of new ChatStore(db, configs).scenes.groups()) {
    const label = scene.name || '多人场景'
    for (const id of appearanceImageIds(scene.options?.appearance)) reference(id, `${label} · 场景外观`)
    for (const asset of scene.options?.imageLibrary ?? []) reference(asset.id, `${label} · ${asset.name}`)
    for (const member of Object.values(scene.options?.members ?? {})) {
      reference(member.avatar, `${label} · 成员头像`)
      reference(member.portrait, `${label} · 成员立绘`)
      reference(member.background, `${label} · 成员氛围背景`)
      for (const asset of member.imageLibrary ?? []) reference(asset.id, `${label} · 成员素材 · ${asset.name}`)
    }
  }
  let incomplete = false
  for (const { id } of db.prepare('SELECT id FROM entity_refs').all() as { id: string }[]) {
    const entity = configs.readEntity(id)
    names.set(id, entity.name)
    if ('issue' in entity) { incomplete = true; continue }
    for (const asset of entity.imageLibrary ?? []) reference(asset.id, `${entity.name} · ${asset.name}`)
    for (const [key, label] of [['avatar', '头像'], ['cover', '封面'], ['portrait', '立绘'], ['background', '背景']] as const) reference(entity.appearance?.[key], `${entity.name} · ${label}`)
  }
  for (const row of db.prepare(`SELECT json_extract(i.resource_json, '$.content.value') AS id, coalesce(json_extract(i.detail_json, '$.references'),'[]') AS refs, s.title FROM reply_resources i JOIN sessions s ON i.session_id=s.id WHERE json_extract(i.resource_json,'$.content.kind')='image'`).iterate() as Iterable<{ id: string; refs: string; title: string }>) {
    reference(row.id, `${row.title} · 回复图片`)
    for (const id of JSON.parse(row.refs) as string[]) reference(id, `${row.title} · 生图参考`)
  }
  for (const row of db.prepare(`SELECT s.title, j.job_json FROM drawing_jobs j JOIN sessions s ON s.id=j.session_id`).iterate() as Iterable<{ title: string; job_json: string }>) {
    const job = JSON.parse(row.job_json) as DrawingRecord
    reference(job.assetId, `${row.title} · 待保存插画`)
    for (const id of job.detail.references) reference(id, `${row.title} · 绘图任务参考`)
  }
  for (const row of db.prepare(`SELECT title, json_extract(settings_json, '$.sceneBackgroundId') AS asset FROM sessions`).iterate() as Iterable<{ title: string; asset: string | null }>) {
    reference(row.asset, `${row.title} · 会话背景`)
  }
  for (const row of db.prepare(`SELECT DISTINCT s.id, s.title, json_extract(i.value,'$.assetId') AS asset FROM sessions s, json_each(s.messages_json) m, json_each(m.value,'$.images') i`).iterate() as Iterable<{ title: string; asset: string }>) reference(row.asset, `${row.title} · 消息附图`)
  for (const row of db.prepare(`SELECT DISTINCT s.id, s.title, i.value AS asset FROM initial_sessions s, json_each(s.content,'$.messages') m, json_each(m.value,'$.images') i`).iterate() as Iterable<{ title: string; asset: string }>) reference(row.asset, `${row.title} · 初始会话附图`)
  return { global, imageLabels, names, incomplete }
}

// 只识别应用写入的文件名。主图、原图和中断的临时文件按同一 ID 一起保护。
function imageGroups(directory: string, paths: Iterable<string>) {
  const groups = new Map<string, { paths: string[]; modified: number }>()
  for (const path of paths) {
    if (dirname(path) !== directory) continue
    const id = /^([a-f0-9-]+)\.png(?:\.original\.(?:jpg|png)|\.pending)?$/.exec(basename(path))?.[1]
    if (!id || !imageAssetIdSchema.safeParse(id).success) continue
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile()) continue
    const group = groups.get(id) ?? { paths: [], modified: 0 }
    group.paths.push(path)
    group.modified = Math.max(group.modified, stat.mtimeMs)
    groups.set(id, group)
  }
  return groups
}

const roots = ['data', 'config', 'cache', 'state'] as const
const categories: UsageCategory[] = ['sessions', 'records', 'images', 'resources', 'cache', 'system']

/** 不跟随目录链接。XDG 目录可以相同或嵌套，同一路径只统计一次。 */
async function inventory(paths: StoragePaths) {
  const files = new Map<string, number>(), visited = new Set<string>()
  async function visit(path: string): Promise<void> {
    if (visited.has(path)) return
    visited.add(path)
    try {
      const info = await lstat(path)
      if (info.isFile()) files.set(path, info.size)
      else if (info.isDirectory()) for (const name of await readdir(path)) await visit(join(path, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  for (const root of roots) await visit(resolve(paths[root]))
  return files
}

export function storageDirectories(paths: StoragePaths) {
  return { config: paths.config, data: paths.data, cache: paths.cache, state: paths.state, legacy: dirname(paths.legacy) }
}

export async function storageUsage(paths: StoragePaths, db: Database.Database, configs: ConfigFiles, protectedImageIds?: readonly string[]): Promise<StorageUsage> {
  const files = await inventory(paths)
  const directories = storageDirectories(paths)
  const groups = categories.map((id) => ({ id, bytes: 0, items: [] as UsageItem[] }))
  function add(id: UsageCategory, label: string, bytes: number, directory: StorageDirectory, extra?: Partial<Pick<UsageItem, 'estimated' | 'clean'>>) {
    const group = groups.find((g) => g.id === id)!
    group.items.push({ label, bytes, directory, ...extra }); group.bytes += bytes
  }
  function take(path: string) { const key = resolve(path), size = files.get(key) ?? 0; files.delete(key); return size }
  function takeTree(path: string) {
    const prefix = resolve(path) + sep
    let bytes = 0
    for (const [key, size] of files) if (key.startsWith(prefix)) { files.delete(key); bytes += size }
    return bytes
  }
  const { global, imageLabels, names, incomplete: incompleteImageReferences } = collectImageReferences(db, configs)
  const protectedSet = new Set((protectedImageIds ?? []).map((id) => id.toLowerCase()))
  const cutoff = Date.now() - orphanImageGraceMs
  // 迁移保留的旧库可能不在四个现行目录内，只检查旧库及其伴随文件。
  let legacy = 0
  for (const suffix of ['', '-wal', '-shm']) {
    const path = paths.legacy + suffix, stat = lstatSync(path, { throwIfNoEntry: false })
    take(path); if (stat?.isFile()) legacy += stat.size
  }
  if (legacy) add('system', '迁移保留的旧版数据库', legacy, 'legacy')
  const images = resolve(paths.data, 'assets', 'images')
  const orphanImageIds: string[] = []
  let cleanableOrphanBytes = 0
  let protectedOrphanCount = 0, protectedOrphanBytes = 0
  for (const [id, group] of imageGroups(images, files.keys())) {
    const size = group.paths.reduce((sum, path) => sum + take(path), 0)
    const labels = imageLabels.get(id)
    if (labels) {
      add('images', labels.join('、'), size, 'data')
    } else if (incompleteImageReferences) {
      add('images', `引用未核实 · ${id}`, size, 'data')
    } else if (protectedSet.has(id) || group.modified >= cutoff) {
      protectedOrphanCount += 1; protectedOrphanBytes += size
    } else {
      orphanImageIds.push(id); cleanableOrphanBytes += size
    }
  }
  if (orphanImageIds.length) {
    add('images', `未引用的图片（${orphanImageIds.length} 张）`, cleanableOrphanBytes, 'data', { clean: 'orphan-images' })
  }
  if (protectedOrphanCount) {
    add('images', `草稿中或刚导入的图片（${protectedOrphanCount} 张，暂不清理）`, protectedOrphanBytes, 'data')
  }
  let globalBytes = take(join(paths.config, 'global/config.json'))
  for (const [label, value] of [['世界书', global.worldBooks], ['用户人设', global.personas]] as const) {
    const bytes = value?.length ? Math.min(globalBytes, Buffer.byteLength(JSON.stringify(value))) : 0
    add('resources', label, bytes, 'config', { estimated: true }); globalBytes -= bytes
  }
  add('resources', '模型连接与其他全局设置', globalBytes, 'config', { estimated: true })
  add('resources', '实体配置', takeTree(join(paths.config, 'entities')), 'config')
  add('resources', '预设库', take(join(paths.config, 'global/presets.json')), 'config')

  // octet_length 读取 SQLite 字段字节数，不把聊天正文或工具结果加载进主进程。
  let payload = 0
  function dbItem(id: UsageCategory, label: string, bytes: number) { payload += bytes; add(id, label, bytes, 'data', { estimated: true }) }
  for (const row of db.prepare(`SELECT s.title, g.name, g.members_json, octet_length(s.title) + octet_length(messages_json) + octet_length(s.context_json) + octet_length(settings_json)
      + coalesce((SELECT sum(octet_length(c.context_json)) FROM member_contexts c WHERE c.session_id=s.id),0) AS bytes FROM sessions s JOIN scenes g ON s.scene_id=g.id`).all() as { name:string; members_json:string; title: string; bytes: number }[]) {
    const label = row.name || (JSON.parse(row.members_json) as string[]).map(id => names.get(id)).join('、')
    dbItem('sessions', `${label} · ${row.title}`, row.bytes)
  }
  for (const [id, label, sql] of [
    ['sessions', '初始会话', 'SELECT sum(octet_length(content)) FROM initial_sessions'],
    ['records', '绘图任务', 'SELECT sum(octet_length(job_json)) FROM drawing_jobs'],
    ['records', '回复资源', 'SELECT sum(octet_length(resource_json)+coalesce(octet_length(detail_json),0)) FROM reply_resources'],
    ['records', '对话语音', 'SELECT sum(octet_length(wav) + octet_length(source_text) + octet_length(spoken_text) + coalesce(octet_length(direction_failure_json),0)) FROM speech_clips'],
    ['records', '工具生成的语音', 'SELECT sum(octet_length(wav)) FROM reply_resource_audio'],
    ['resources', '参考音频', 'SELECT sum(octet_length(wav)) FROM speech_references'],
    ['records', '历史请求快照', 'SELECT sum(octet_length(payload_json) + coalesce(octet_length(sources_json),0) + coalesce(octet_length(image_refs_json),0)) FROM request_snapshots'],
    ['records', '历史请求共享图片', 'SELECT sum(octet_length(data)) FROM request_images'],
    ['records', '运行输入与结果', 'SELECT sum(octet_length(input_json) + octet_length(text) + octet_length(result_json) + coalesce(octet_length(error),0)) FROM chat_runs JOIN run_inputs ON run_id=id'],
    ['records', '发送前与应答后处理', 'SELECT sum(octet_length(summary_json) + octet_length(detail_json) + octet_length(retained_json) + coalesce(octet_length(resume_json),0)) FROM processing_runs'],
    ['records', '生成步骤', 'SELECT sum(octet_length(json)) FROM run_steps'],
    ['records', '工具调用', 'SELECT sum(octet_length(json)) FROM tool_calls'],
    ['records', '工具调用组', 'SELECT sum(octet_length(json)) FROM tool_groups'],
    ['records', '状态面板快照', 'SELECT sum(octet_length(data_json)) FROM status_turns'],
    ['resources', '场景共享状态', 'SELECT sum(octet_length(values_json) + octet_length(writers_json)) FROM scene_status'],
    ['resources', '数据表记录', 'SELECT sum(octet_length(content)) FROM data_rows'],
    ['records', '数据表变更', 'SELECT sum(octet_length(patch)) FROM data_changes'],
    ['resources', '记忆本条目', 'SELECT sum(octet_length(entry_json) + octet_length(key)) FROM memory_entries'],
  ] as const) dbItem(id, label, db.prepare(sql).pluck().get() as number | null ?? 0)

  // 与上面的同步查询在同一轮事件循环取样，包含尚未写回主库的 WAL 页。
  let databaseBytes = 0
  for (const suffix of ['', '-wal', '-shm']) {
    const path = join(paths.data, 'conversations.sqlite' + suffix)
    take(path); databaseBytes += lstatSync(path, { throwIfNoEntry: false })?.size ?? 0
  }
  const pageSize = db.pragma('page_size', { simple: true }) as number
  const freelistCount = db.pragma('freelist_count', { simple: true }) as number
  const freeBytes = Math.max(0, pageSize * freelistCount)
  const reclaimableBytes = freeBytes >= minCompactableBytes ? freeBytes : 0
  if (reclaimableBytes > 0) {
    add('system', '可回收的数据库空闲空间', reclaimableBytes, 'data', { estimated: true, clean: 'database' })
  }
  add('system', '数据库索引、日志与其他开销', Math.max(0, databaseBytes - payload - reclaimableBytes), 'data', { estimated: true })
  add('system', '加密凭据库', takeTree(join(paths.data, 'credentials')), 'data')
  const tokenizers = join(paths.cache, 'tokenizers')
  let tokenBytes = 0
  for (const name of tokenizerCacheNames) tokenBytes += take(join(tokenizers, name))
  add('cache', '分词词表', tokenBytes, 'cache', { clean: 'tokenizers' })
  // Chromium 也会在 sessionData 下创建缓存；不能把整个 electron 目录视作缓存。
  const electronState = join(paths.state, 'electron')
  const graphics = ['GPUCache', 'GPUPersistentCache', 'GrShaderCache', 'ShaderCache', 'DawnGraphiteCache', 'DawnWebGPUCache']
  add('cache', '图形渲染缓存（应用管理）', graphics.reduce((sum, name) => sum + takeTree(join(electronState, name)), 0), 'state')
  add('cache', '代码编译缓存（应用管理）', takeTree(join(electronState, 'Code Cache')), 'state')
  const stateCache = takeTree(join(electronState, 'Cache'))
  const diskCache = resolve(paths.cache) !== resolve(paths.state) ? takeTree(join(paths.cache, 'electron')) : 0
  add('cache', '应用磁盘缓存', stateCache + diskCache, diskCache ? 'cache' : 'state', { clean: 'electron' })
  add('system', '应用运行状态', takeTree(electronState), 'state')
  for (const root of roots) {
    let bytes = 0
    for (const [path, size] of files) if (path.startsWith(resolve(paths[root]) + sep)) { files.delete(path); bytes += size }
    if (bytes) add('system', { data: '其他数据文件', state: '其他状态文件', cache: '其他缓存目录文件', config: '其他配置文件' }[root], bytes, root)
  }
  for (const group of groups) group.items.sort((a, b) => b.bytes - a.bytes)
  return { directories, databaseBytes, protectedOrphanCount, orphanImageIds, groups: groups.sort((a, b) => b.bytes - a.bytes), total: groups.reduce((sum, g) => sum + g.bytes, 0) }
}

export function clearTokenizerFiles(paths: StoragePaths): void {
  const directory = join(paths.cache, 'tokenizers')
  if (![paths.cache, directory].every((path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory())) return
  for (const name of tokenizerCacheNames) {
    const path = join(directory, name)
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) unlinkSync(path)
  }
}

export async function cleanOrphanImages(
  paths: StoragePaths,
  db: Database.Database,
  configs: ConfigFiles,
  { protectedIds, confirmedIds }: { protectedIds: string[]; confirmedIds: string[] },
): Promise<void> {
  const confirmed = new Set(confirmedIds)
  for (const id of protectedIds) confirmed.delete(id.toLowerCase())
  if (!confirmed.size) return
  const cutoff = Date.now() - orphanImageGraceMs
  const directory = join(paths.data, 'assets', 'images')
  if (![paths.data, dirname(directory), directory].every(path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory())) throw new Error('图片目录无法核实，已取消清理。')
  const files = await readdir(directory)
  // 枚举后再复核引用，直到删除完成不再让出主进程事件循环。
  const { imageLabels, incomplete } = collectImageReferences(db, configs)
  if (incomplete) throw new Error('有实体配置无法读取，无法核实图片引用，已取消清理。')
  const candidates = files.filter(name => confirmed.has(name.split('.')[0])).map(name => join(directory, name))
  for (const [id, group] of imageGroups(directory, candidates)) {
    if (!confirmed.has(id) || imageLabels.has(id) || group.modified >= cutoff) continue
    for (const path of group.paths) unlinkSync(path)
  }
}

export function compactDatabase(db: Database.Database): void {
  if (db.memory) return
  const running = db.prepare("SELECT 1 FROM chat_runs WHERE status = 'running' LIMIT 1").get()
  if (running) throw new Error('当前有会话正在生成，请结束后再回收数据库空间。')
  const pageSize = db.pragma('page_size', { simple: true }) as number
  const pages = db.pragma('page_count', { simple: true }) as number
  db.pragma('wal_checkpoint(TRUNCATE)')
  const { bavail, bsize } = statfsSync(db.name)
  if (bavail * bsize < 2 * pages * pageSize) {
    throw new Error('磁盘可用空间不足，回收数据库空间至少需要预留双倍数据库文件的空间。')
  }
  db.exec('VACUUM')
  db.pragma('wal_checkpoint(TRUNCATE)')
}
