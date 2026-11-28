import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type Database from 'better-sqlite3'
import type { ModuleInstance } from '../contracts/chat'
import { speechConfigVersion, speechModuleConfig, speechModuleId, speechReferenceSchema, speechTranscriptLimit, type VoicePreset } from '../contracts/speech'
import type { ConfigFiles } from './config-files'

const legacyVoice = z.strictObject({ reference: speechReferenceSchema.nullable(), transcript: z.string().trim().max(speechTranscriptLimit) })
const legacyModule = legacyVoice.extend({
  primaryAliases: z.string().default(''),
  speakers: z.array(legacyVoice.extend({ id: z.uuid(), name: z.string(), aliases: z.string() })).default([]),
})
const marker = 'voice-library-v1'

/** 只迁移一次。全局音色、实体及预设随同一个配置发布事务提交。 */
export function migrateVoiceLibrary(db: Database.Database, files: ConfigFiles): void {
  if (!files.hasGlobal() || db.prepare('SELECT 1 FROM configuration_initializations WHERE name = ?').get(marker)) return
  const global = files.global(), library = [...global.voiceLibrary ?? []]
  const presets = files.hasPresets() ? files.presets() : undefined
  const entities = (db.prepare('SELECT id FROM entity_refs ORDER BY rowid').all() as { id: string }[]).map(({ id }) => files.entity(id))
  function addVoice(name: string, { reference, transcript }: z.infer<typeof legacyVoice>): string | null {
    if (!reference && !transcript) return null
    const existing = reference && library.find((voice) => voice.reference?.id === reference.id && voice.transcript === transcript)
    if (existing) return existing.id
    const voice: VoicePreset = { id: randomUUID(), name: name.slice(0, 120).trim(), note: '', reference, transcript }
    library.push(voice)
    return voice.id
  }
  function rewrite<T extends Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>>(item: T, owner: string): T {
    if (item.moduleId !== speechModuleId || item.configVersion !== 1) return item
    const parsed = legacyModule.safeParse(item.config)
    if (!parsed.success) throw new Error(`无法迁移「${owner}」的角色语音配置，未改写现有音色。`)
    const old = parsed.data
    const config = speechModuleConfig.parse({
      voiceId: addVoice(`${owner} · 主音色`, old), primaryAliases: old.primaryAliases,
      speakers: old.speakers.map(({ id, name, aliases, ...voice }) => ({ id, name, aliases, voiceId: addVoice(`${owner} · ${name}`, voice) })),
    })
    return { ...item, configVersion: speechConfigVersion, config }
  }
  db.transaction(() => {
    for (const entity of entities) {
      const instances = entity.instances.map((item) => rewrite(item, entity.name))
      if (instances.some((item, index) => item !== entity.instances[index])) files.saveEntity({ ...entity, instances, revision: entity.revision + 1 })
    }
    if (presets) {
      const updated = presets.presets.map((preset) => {
        const modules = preset.modules.map((item) => rewrite(item, preset.name))
        return modules.some((item, index) => item !== preset.modules[index]) ? { ...preset, modules, revision: preset.revision + 1 } : preset
      })
      if (updated.some((item, index) => item !== presets.presets[index])) files.savePresets({ ...presets, presets: updated, revision: presets.revision + 1 })
    }
    if (library.length !== (global.voiceLibrary?.length ?? 0)) files.saveGlobal({ ...global, voiceLibrary: library, revision: global.revision + 1 })
    db.prepare('INSERT INTO configuration_initializations(name) VALUES (?)').run(marker)
  })()
  files.flush()
}
