import type Database from 'better-sqlite3'
import type { SceneOptions, SessionContext } from '../contracts/chat'
import type { InitialSession } from '../contracts/initial-sessions'
import { mergeProcessing, migrateParticipation, type FlowMigration } from '../contracts/processing-migration'
import { ChatStore } from './chat-store'
import type { ConfigFiles } from './config-files'

const marker = 'processing-flow-v1'
export function migrateProcessing(db: Database.Database, files: ConfigFiles) {
  if (db.prepare('SELECT 1 FROM configuration_initializations WHERE name=?').get(marker)) return
  const { entities, unavailableEntities } = new ChatStore(db, files).entityCatalog()
  const migrations: FlowMigration[] = []
  db.transaction(() => {
    for (const entity of entities) {
      const instances = mergeProcessing(entity.instances, migrations)
      if (instances !== entity.instances) files.saveEntity({ ...entity, instances, revision: entity.revision + 1 })
    }
    if (files.hasPresets()) {
      const library = files.presets()
      const presets = library.presets.map(p => {
        const modules = mergeProcessing(p.modules)
        return modules === p.modules ? p : { ...p, modules, revision: p.revision + 1 }
      })
      if (presets.some((p, i) => p !== library.presets[i])) files.savePresets({ ...library, presets, revision: library.revision + 1 })
    }
    for (const row of db.prepare('SELECT id, options_json FROM scenes WHERE options_json IS NOT NULL').all() as { id: string; options_json: string }[]) {
      const options: SceneOptions = JSON.parse(row.options_json), count = migrations.length
      for (const member of Object.values(options.members ?? {})) if (member.instances) member.instances = mergeProcessing(member.instances, migrations)
      if (count !== migrations.length) db.prepare('UPDATE scenes SET options_json=?, revision=revision+1 WHERE id=?').run(JSON.stringify(options), row.id)
    }
    if (migrations.length) {
      for (const table of ['sessions', 'member_contexts']) {
        const rows = db.prepare(`SELECT rowid AS key, context_json FROM ${table}`).all() as { key: number; context_json: string }[]
        const update = db.prepare(`UPDATE ${table} SET context_json=? WHERE rowid=?`)
        for (const row of rows) {
          const context: SessionContext = JSON.parse(row.context_json)
          if (context.includedInstances && migrateParticipation(context, migrations)) update.run(JSON.stringify(context), row.key)
        }
      }
      const rows = db.prepare('SELECT id, content FROM initial_sessions').all() as { id: string; content: string }[]
      for (const row of rows) {
        const initial: InitialSession = JSON.parse(row.content)
        if (initial.members.map(member => migrateParticipation(member, migrations)).some(Boolean)) {
          db.prepare('UPDATE initial_sessions SET content=?, revision=revision+1 WHERE id=?').run(JSON.stringify(initial), row.id)
        }
      }
    }
    if (!unavailableEntities.length) db.prepare('INSERT INTO configuration_initializations(name) VALUES (?)').run(marker)
  })()
  files.flush()
}
