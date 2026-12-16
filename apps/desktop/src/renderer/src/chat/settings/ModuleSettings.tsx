import type { ComponentType } from 'react'
import { BookOpen, Dices, Globe, LayoutPanelTop, Mic, Package, Paintbrush, User, Users, type LucideIcon } from 'lucide-react'
import type { ModuleSettingsProps } from './module-settings-props'
import type { ModuleGlobalSettings } from '@chatsupi/core/preset-contracts'
import { ImagePresetSettings } from './ImagePresetSettings'
import { NetworkSettings } from './NetworkSettings'
import { SpeechServiceSettings } from './SpeechServiceSettings'
import { CharacterSettings } from './CharacterSettings'
import { RandomSourceSettings } from './RandomSourceSettings'
import { PersonaSettings } from './PersonaSettings'
import { WorldBookSettings } from './WorldBookSettings'
import { StatusPanelSettings } from './StatusPanelSettings'

const editors: Record<string, ComponentType<ModuleSettingsProps>> = {
  'image-presets': ImagePresetSettings,
  'search-credentials': NetworkSettings,
  'speech-service': SpeechServiceSettings,
  'user-personas': PersonaSettings,
  'character-profiles': CharacterSettings,
  'random-sources': RandomSourceSettings,
  'world-books': WorldBookSettings,
  'status-panels': StatusPanelSettings,
}

const icons: Record<string, LucideIcon> = {
  'image-presets': Paintbrush,
  'search-credentials': Globe,
  'speech-service': Mic,
  'user-personas': User,
  'character-profiles': Users,
  'random-sources': Dices,
  'world-books': BookOpen,
  'status-panels': LayoutPanelTop,
}

const keywords: Record<string, string> = {
  'image-presets': '绘图 插画 图片 comfyui 画幅 凭据',
  'search-credentials': '网络 代理 proxy 搜索 tavily exa 凭据',
  'speech-service': '语音 tts 配音 音色 朗读 试听',
  'user-personas': '用户 人设 称呼 身份 默认',
  'character-profiles': '角色 设定 性格 开场白 导入 导出',
  'random-sources': '随机 词库 权重 宏 抽签',
  'world-books': '世界书 关键词 常驻 酒馆 导入',
  'status-panels': '状态 面板 样式 字段 结算',
}

export function moduleSettingsIcon(editor: string): LucideIcon {
  return icons[editor] ?? Package
}

export function moduleSettingsKeywords(editor: string): string {
  return keywords[editor] ?? ''
}

export function ModuleSettings({ definition, ...props }: ModuleSettingsProps & { definition: ModuleGlobalSettings }) {
  const Editor = editors[definition.editor]
  return Editor ? <Editor {...props} /> : <p className="error-box" role="alert">此模块的全局设置编辑器不可用：{definition.editor}</p>
}
