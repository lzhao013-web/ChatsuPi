import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ModuleInstance, SessionContext } from '../contracts/chat'
import { statusPanelBindingSchema, statusPanelConfigVersion, statusPanelModuleId, statusPanelSchema, statusStateKey } from '../contracts/status-panel'
import type { ConfigFiles } from './config-files'
import { ChatStore } from './chat-store'

const marker = 'status-panel-library-v1'

export function migrateStatusPanels(db: Database.Database, files: ConfigFiles): void {
  if (!files.hasGlobal() || db.prepare('SELECT 1 FROM configuration_initializations WHERE name = ?').get(marker)) return
  const global = files.global(), library = [...global.statusPanels ?? []]
  const { entities, unavailableEntities } = new ChatStore(db, files).entityCatalog()
  const presets = files.hasPresets() ? files.presets() : undefined
  const migrated = new Map<string, string>()
  function rewrite<T extends Pick<ModuleInstance, 'moduleId' | 'configVersion' | 'config'>>(item: T, owner: string, instanceId?: string): T {
    if (item.moduleId !== statusPanelModuleId || item.configVersion !== 1) return item
    const parsed = statusPanelSchema.safeParse(item.config.panel)
    // 损坏的旧配置原样保留，沿用不可用模块的修复入口。
    if (!parsed.success) return item
    const groupId = randomUUID(), styleId = randomUUID()
    const { fields, layout } = parsed.data
    library.push({ id: groupId, fields, styles: [{ id: styleId, name: `${owner} · 状态面板`.slice(0, 120), layout }] })
    if (instanceId) migrated.set(instanceId, groupId)
    return { ...item, configVersion: statusPanelConfigVersion, config: statusPanelBindingSchema.parse({ styleId }) }
  }
  db.transaction(() => {
    for (const entity of entities) {
      const instances = entity.instances.map((item) => rewrite(item, entity.name, item.instanceId))
      if (instances.some((item, i) => item !== entity.instances[i])) files.saveEntity({ ...entity, instances, revision: entity.revision + 1 })
    }
    if (presets) {
      const updated = presets.presets.map((preset) => {
        const modules = preset.modules.map((item) => rewrite(item, preset.name))
        return modules.some((item, i) => item !== preset.modules[i]) ? { ...preset, modules, revision: preset.revision + 1 } : preset
      })
      if (updated.some((item, i) => item !== presets.presets[i])) files.savePresets({ ...presets, presets: updated, revision: presets.revision + 1 })
    }
    if (library.length !== (global.statusPanels?.length ?? 0)) files.saveGlobal({ ...global, statusPanels: library, revision: global.revision + 1 })
    if (migrated.size) {
      const sessions = db.prepare('SELECT id, context_json FROM sessions WHERE json_type(context_json, \'$.statusEdits\') = \'object\'').all() as { id: string; context_json: string }[]
      const updateContext = db.prepare('UPDATE sessions SET context_json = ? WHERE id = ?')
      for (const { id, context_json } of sessions) {
        const context: SessionContext = JSON.parse(context_json)
        const edits = context.statusEdits!
        let changed = false
        for (const [instanceId, values] of Object.entries(edits)) {
          const groupId = migrated.get(instanceId)
          if (!groupId) continue
          edits[statusStateKey(instanceId, groupId)] = values
          delete edits[instanceId]
          changed = true
        }
        if (changed) updateContext.run(JSON.stringify(context), id)
      }
      db.prepare(`UPDATE status_turns AS turns SET data_json = json_set(turns.data_json, '$.groupId', migration.value)
        FROM json_each(?) AS migration WHERE json_extract(turns.data_json, '$.instanceId') = migration.key
        AND json_type(turns.data_json, '$.groupId') IS NULL`).run(JSON.stringify(Object.fromEntries(migrated)))
    }
    if (!unavailableEntities.length) db.prepare('INSERT INTO configuration_initializations(name) VALUES (?)').run(marker)
  })()
  files.flush()
}
