import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { GlobalPreset } from '../contracts/presets'
import type { ChatCommand } from '../contracts/chat'
import type { ModuleRegistry } from '../modules/registry'
import { clonePreset, instantiatePreset, templatesFromInstances } from '../modules/presets'
import type { ChatStore } from './chat-store'

export class PresetStore {
  constructor(private readonly store: ChatStore, private readonly registry: ModuleRegistry, db: Database.Database, initial: GlobalPreset[]) {
    store.configs.flush()
    if (!db.prepare("SELECT name FROM configuration_initializations WHERE name='presets'").get()) {
      store.transaction(() => {
        if (!store.configs.hasPresets()) {
          initial.forEach((preset) => registry.validate(instantiatePreset(preset)))
          store.configs.savePresets({ schemaVersion: 1, revision: 1, presets: structuredClone(initial) })
        } else store.configs.presets()
        db.prepare("INSERT INTO configuration_initializations VALUES ('presets')").run()
      })
    }
    store.configs.presets()
  }
  get(id: string, revision?: number): GlobalPreset {
    const preset = this.store.configs.presets().presets.find((item) => item.id === id)
    if (!preset) throw new Error('预设不存在，请重新加载列表')
    if (revision !== undefined && preset.revision !== revision) throw new Error('预设已更新，请重新加载后操作')
    return preset
  }
  command(command: Extract<ChatCommand, { type: `preset.${string}` }>): string | null {
    const library = this.store.configs.presets()
    let result: string | null = null
    switch (command.type) {
      case 'preset.save': {
        const old = command.id === null ? null : this.get(command.id, command.revision)
        if (old === null && command.revision !== 0) throw new Error('新预设修订必须为 0')
        const preset: GlobalPreset = { ...command.content, appearance: command.content.appearance ?? old?.appearance, id: old?.id ?? randomUUID(), revision: (old?.revision ?? 0) + 1 }
        this.registry.validate(instantiatePreset(preset))
        if (old) library.presets = library.presets.map((item) => item.id === old.id ? preset : item)
        else library.presets.push(preset)
        result = preset.id
        break
      }
      case 'preset.copy': {
        const copy = clonePreset(this.get(command.id, command.revision), command.name)
        library.presets.push(copy); result = copy.id
        break
      }
      case 'preset.delete': {
        this.get(command.id, command.revision)
        library.presets = library.presets.filter((item) => item.id !== command.id)
        break
      }
      case 'preset.from-entity': {
        const entity = this.store.entity(command.entityId)
        if (entity.revision !== command.entityRevision) throw new Error('实体已更新，请重新加载后另存')
        const preset: GlobalPreset = { id: randomUUID(), revision: 1, name: command.name, description: command.description, modules: templatesFromInstances(entity.instances), ...(entity.appearance ? { appearance: structuredClone(entity.appearance) } : {}) }
        library.presets.push(preset); result = preset.id
        break
      }
    }
    this.store.transaction(() => this.store.configs.savePresets({ ...library, revision: library.revision + 1 }))
    return result
  }
}
