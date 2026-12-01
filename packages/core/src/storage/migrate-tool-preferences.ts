import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { SessionContext } from '../contracts/chat'
import type { SessionSettings } from '../contracts/configuration'
import { toolPreferenceKey } from '../contracts/tools'
import type { ConfigFiles } from './config-files'

export function migrateToolPreferences(db: Database.Database, files: ConfigFiles): void {
  if (db.prepare("SELECT name FROM configuration_initializations WHERE name = 'tool-preferences'").get()) return
  db.transaction(() => {
    const rows = db.prepare(`SELECT id, entity_id, settings_json, context_json FROM sessions
      WHERE json_array_length(context_json, '$.disabledTools') > 0`).all() as { id: string; entity_id: string; settings_json: string; context_json: string }[]
    const update = db.prepare('UPDATE sessions SET context_json = ? WHERE id = ?')
    let complete = true
    for (const row of rows) {
      const entity = files.readEntity(row.entity_id)
      if ('issue' in entity) { complete = false; continue }
      const context = JSON.parse(row.context_json) as SessionContext
      const { workspaceDirectory } = JSON.parse(row.settings_json) as SessionSettings
      const migrated = new Map<string, string>()
      for (const instance of entity.instances) {
        const { instanceId, moduleId, configVersion, config } = instance
        // 仅匹配已发布过的配置格式和版本。旧授权和调用记录不在此处迁移。
        const legacy = moduleId === 'file-tools' && configVersion === 2
          ? { versions: ['2.0.0', '3.0.0'], tools: ['read', 'list', 'search'], scope: [workspaceDirectory] }
          : moduleId === 'web-tools' && configVersion === 1
            ? { versions: ['1.0.0', '1.1.0'], tools: ['search', 'fetch'], scope: [] }
            : null
        if (legacy === null) continue
        for (const toolId of legacy.tools) {
          const preference = toolPreferenceKey({ instanceId, moduleId, toolId })
          for (const version of legacy.versions) {
            const key = createHash('sha256').update(JSON.stringify([instanceId, moduleId, version, configVersion, config, toolId, ...legacy.scope])).digest('hex')
            if (context.disabledTools.includes(key)) migrated.set(key, preference)
          }
        }
      }
      if (migrated.size > 0) {
        context.disabledTools = [...new Set(context.disabledTools.map((key) => migrated.get(key) ?? key))]
        update.run(JSON.stringify(context), row.id)
      }
    }
    if (complete) db.prepare("INSERT INTO configuration_initializations VALUES ('tool-preferences')").run()
  })()
}
