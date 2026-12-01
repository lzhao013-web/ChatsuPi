import type { Entity, ModuleInstance } from '../contracts/chat'
import { statusDesignCharacterLimit, type StatusDesignCharacter } from '../contracts/status-panel'
import type { ModuleRegistry } from '../modules/registry'

export function statusDesignCharacter(entity: Entity, instance: ModuleInstance, registry: ModuleRegistry, globalRevision: number): StatusDesignCharacter | null {
  if (!instance.enabled || registry.configurationIssue(instance)) return null
  const { contributions, variables } = registry.resolve(instance)
  const name = variables.find(({ name }) => name === 'char')?.value ?? entity.name
  const text = contributions.filter(({ characterDefinition }) => characterDefinition)
    .map((item) => item.text.replace(/\{\{char\}\}/gu, () => name).trim()).filter(Boolean).join('\n\n')
  if (!text) return null
  // 只取实体的角色贡献。其他宏按原文发送，不展开会话变量，也不读取开场白或聊天。
  return {
    target: { entityId: entity.id, instanceId: instance.instanceId, revision: entity.revision,
      ...(registry.characterProfileId(instance) ? { globalRevision } : {}) },
    label: name === entity.name ? entity.name : `${entity.name} · ${name}`,
    text: text.slice(0, statusDesignCharacterLimit),
  }
}