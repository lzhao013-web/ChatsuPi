import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { instanceSchema, type Entity, type ModuleInstance, type UnavailableEntity } from '../contracts/chat'
import { imageLibrarySchema } from '../contracts/illustration'
import { entityAppearanceSchema } from '../contracts/appearance'
import { globalConfigurationSchema, replyDisplayModeSchema, type GlobalConfiguration } from '../contracts/configuration'
import { presetLibrarySchema, type PresetLibrary } from '../contracts/presets'

const entitySchema = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(120), revision: z.number().int().positive(), instances: z.array(instanceSchema), imageLibrary: imageLibrarySchema.optional(), appearance: entityAppearanceSchema.optional(), replyDisplayMode: replyDisplayModeSchema.optional() }).strict()
const fingerprint = (text: string | null) => text === null ? null : createHash('sha256').update(text).digest('hex')
/** 文件为配置唯一来源。数据库队列只记录未完成的发布，不提供第二个可编辑副本。 */
export class ConfigFiles {
  constructor(private readonly root: string, private readonly db: Database.Database,
    private readonly migrateModule: <T extends Pick<ModuleInstance, 'moduleId' | 'config' | 'configVersion'>>(item: T) => T = (item) => item) {}
  private file(key: string): string {
    if (key !== 'global/config.json' && key !== 'global/presets.json' && !/^entities\/[0-9a-f-]{36}\.json$/.test(key)) throw new Error('无效的配置文件身份')
    return join(this.root, key)
  }
  private text(key: string): string | null { const file = this.file(key); return existsSync(file) ? readFileSync(file, 'utf8') : null }
  global(): GlobalConfiguration { const text = this.text('global/config.json'); if (text === null) throw new Error('全局配置不存在'); return globalConfigurationSchema.parse(JSON.parse(text)) }
  hasGlobal(): boolean { return this.text('global/config.json') !== null }
  readEntity(id: string): Entity | UnavailableEntity {
    const file = this.file(`entities/${id}.json`)
    const unavailable = (issue: string, name?: string): UnavailableEntity => ({ id, name: name || `实体 ${id.slice(0, 8)}`, issue })
    let raw: unknown
    try { raw = JSON.parse(readFileSync(file, 'utf8')) }
    catch (error) {
      if (error instanceof SyntaxError) return unavailable('配置文件不是有效的 JSON。')
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' && this.db.inTransaction) {
        // 同一事务内新建的场景成员尚未发布到磁盘。只读取首次创建的配置，不掩盖已有文件丢失。
        const pending = this.db.prepare('SELECT content FROM config_publications WHERE path = ? AND previous_hash IS NULL ORDER BY id DESC LIMIT 1')
          .get(`entities/${id}.json`) as { content: string | null } | undefined
        if (pending?.content) return entitySchema.parse(JSON.parse(pending.content))
      }
      if (code === 'ENOENT') return unavailable('找不到实体配置文件。')
      if (code === 'EACCES' || code === 'EPERM' || code === 'EISDIR') return unavailable(`无法读取实体配置文件（${code}）。`)
      throw error
    }
    const parsed = entitySchema.safeParse(raw)
    if (!parsed.success) {
      const name = entitySchema.shape.name.safeParse(raw && typeof raw === 'object' && 'name' in raw ? raw.name : undefined).data
      const paths = parsed.error.issues.map(({ path }) => path.join('.'))
      const where = paths.slice(0, 4).filter(Boolean).join('、')
      return unavailable(where ? `字段缺失或格式不正确：${where}${paths.length > 4 ? ` 等 ${paths.length} 处` : ''}。` : '实体配置格式不正确。', name)
    }
    const entity = parsed.data
    if (entity.id !== id) return unavailable('配置中的实体 ID 与文件名不一致。', entity.name)
    return { ...entity, instances: entity.instances.map(this.migrateModule) }
  }
  entity(id: string): Entity {
    const item = this.readEntity(id)
    if ('issue' in item) throw new Error(`实体「${item.name}」配置异常：${item.issue}（entities/${id}.json）`)
    return item
  }
  queue(key: string, value: unknown | null): void {
    if (!this.db.inTransaction) throw new Error('配置发布必须与业务变更一起提交')
    const text = value === null ? null : JSON.stringify(value, null, 2) + '\n'
    this.db.prepare('INSERT INTO config_publications (path, content, previous_hash) VALUES (?, ?, ?)').run(key, text, fingerprint(this.text(key)))
  }
  hasPresets(): boolean { return this.text('global/presets.json') !== null }
  presets(): PresetLibrary {
    const text = this.text('global/presets.json')
    if (text === null) throw new Error('全局预设库缺失，请恢复配置文件，不会重新生成示例')
    const library = presetLibrarySchema.parse(JSON.parse(text))
    return { ...library, presets: library.presets.map((preset) => ({ ...preset, modules: preset.modules.map(this.migrateModule) })) }
  }
  savePresets(value: PresetLibrary): void { this.queue('global/presets.json', presetLibrarySchema.parse(value)) }
  saveGlobal(value: GlobalConfiguration): void { globalConfigurationSchema.parse(value); this.queue('global/config.json', value) }
  saveEntity(value: Entity): void { entitySchema.parse(value); this.queue(`entities/${value.id}.json`, value) }
  deleteEntity(id: string): void { this.queue(`entities/${id}.json`, null) }
  flush(): void {
    const jobs = this.db.prepare('SELECT id, path, content, previous_hash FROM config_publications ORDER BY id').all() as { id: number; path: string; content: string | null; previous_hash: string | null }[]
    for (const job of jobs) {
      const current = this.text(job.path)
      if (current !== job.content) {
        if (fingerprint(current) !== job.previous_hash) throw new Error(`配置存在外部修改冲突，未覆盖：${job.path}`)
        const file = this.file(job.path)
        if (job.content === null) rmSync(file)
        else {
          mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
          const temporary = `${file}.pending`
          const fd = openSync(temporary, 'w', 0o600)
          try { writeFileSync(fd, job.content, 'utf8'); fsyncSync(fd) } finally { closeSync(fd) }
          renameSync(temporary, file)
        }
      }
      this.db.prepare('DELETE FROM config_publications WHERE id = ?').run(job.id)
    }
  }
}
