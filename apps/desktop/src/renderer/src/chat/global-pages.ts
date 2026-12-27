import { Boxes, FlaskConical, Gauge, HardDrive, Image, MessageSquare, BookOpen, Dices, Globe, LayoutPanelTop, Mic, Package, Paintbrush, User, Users, type LucideIcon } from 'lucide-react'
import type { ChatState } from '@chatsupi/core/chat-contracts'

export type SettingsPage = 'models' | 'chat' | 'budget' | 'appearance' | 'local-data' | 'experimental' | `module:${string}`
const applicationPages = [
  { id: 'models', label: '模型配置', icon: Boxes, keywords: '模型 连接 api key 代理 proxy 思考 快捷列表 chatgpt vertex' },
  { id: 'chat', label: '聊天', icon: MessageSquare, keywords: '发送键 快捷键 标题 分词 词表 通知 后台' },
  { id: 'budget', label: '运行预算', icon: Gauge, keywords: '预算 超时 timeout 上限 请求 工具 正则' },
  { id: 'appearance', label: '外观', icon: Image, keywords: '主题 浅色 深色 配色 背景 模糊 遮罩 字体 排版 字号 行高' },
  { id: 'local-data', label: '本地数据', icon: HardDrive, keywords: '本地 存储 空间 占用 缓存 清理 目录' },
  { id: 'experimental', label: '实验性', icon: FlaskConical, keywords: '实验 模块 自动授权 工具 重置 AI 向导 AI向导' },
] as const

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
  'speech-service': '语音预设 tts 配音 音色库 朗读 试听 凭据',
  'user-personas': '用户 人设 人设库 称呼 身份 默认',
  'character-profiles': '角色 设定 性格 开场白 导入 导出',
  'random-sources': '随机 词库 权重 宏 抽签',
  'world-books': '世界书 世界书库 关键词 常驻 酒馆 导入',
  'status-panels': '状态 面板 样式 字段 结算',
}

function moduleSettingsIcon(editor: string): LucideIcon {
  return icons[editor] ?? Package
}

function moduleSettingsKeywords(editor: string): string {
  return keywords[editor] ?? ''
}

export function globalPages(state: ChatState) {
  const modules = state.modules.flatMap(module => {
    const settings = module.globalSettings
    if (!settings) return []
    return [{ ...settings, id: `module:${module.moduleId}` as const, icon: moduleSettingsIcon(settings.editor),
      keywords: `${settings.description} ${moduleSettingsKeywords(settings.editor)}` }]
  })
  return { application: applicationPages, modules, all: [...applicationPages, ...modules] }
}
