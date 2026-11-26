import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type Database from 'better-sqlite3'
import { z } from 'zod'
import { instanceSchema, type Entity, type ModuleInstance } from '../contracts/chat'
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
  entity(id: string): Entity {
    const text = this.text(`entities/${id}.json`)
    if (text === null) throw new Error('实体配置不存在')
    const entity = entitySchema.parse(JSON.parse(text))
    if (entity.id !== id) throw new Error('实体配置文件身份不匹配')
    return { ...entity, instances: entity.instances.map(this.migrateModule) }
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
