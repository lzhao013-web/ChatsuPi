import {
  anthropicThinkingControls, compatibleThinkingControls,
  type ProviderSettings, type SessionThinkingLevel, type SessionThinkingState,
  type ThinkingCapabilityInfo, type ThinkingControl, type ThinkingLevel,
} from '@chatsupi/core/model'

const levelLabels: Record<ThinkingLevel, string> = {
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

const compactLevelLabels: Record<ThinkingLevel, string> = {
  off: '关',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最高',
}

export const thinkingControlLabels: Record<ThinkingControl, string> = {
  none: '不支持思考控制',
  openai: 'OpenAI 标准（reasoning_effort，分档）',
  'chat-template': '聊天模板开关（llama.cpp / vLLM）',
  qwen: '通义 / 百炼开关（enable_thinking）',
  'qwen-effort': '通义 / 百炼分档（enable_thinking + reasoning_effort）',
  deepseek: 'DeepSeek / MiMo 开关（thinking.type）',
  'deepseek-effort': 'DeepSeek 分档（thinking.type + reasoning_effort）',
  zai: '智谱 GLM 开关（thinking.type）',
  'zai-effort': '智谱 GLM 分档（thinking.type + reasoning_effort）',
  openrouter: 'OpenRouter（reasoning.effort，分档）',
  'anthropic-adaptive': 'Anthropic 自适应思考（effort）',
  'anthropic-budget': 'Anthropic 预算制思考（budget_tokens）',
}

const shortProtocolLabels: Record<ThinkingCapabilityInfo['protocol'], string> = {
  none: '不支持思考控制',
  'auto-openai': 'OpenAI reasoning_effort（默认兼容）',
  openai: 'OpenAI reasoning_effort',
  'chat-template': '聊天模板开关',
  qwen: '通义 / 百炼开关',
  'qwen-effort': '通义 / 百炼分档',
  deepseek: 'DeepSeek / MiMo 开关',
  'deepseek-effort': 'DeepSeek 分档',
  zai: '智谱 GLM 开关',
  'zai-effort': '智谱 GLM 分档',
  openrouter: 'OpenRouter reasoning.effort',
  'anthropic-adaptive': 'Anthropic 自适应思考',
  'anthropic-budget': 'Anthropic 预算制思考',
}

const sourceLabels: Record<ThinkingCapabilityInfo['source'], string> = {
  manual: '手动指定',
  'pi-endpoint': 'Pi 目录已匹配',
  custom: '未匹配到协议',
}

export function controlsForProvider(kind: ProviderSettings['kind']): readonly ThinkingControl[] {
  return kind === 'anthropic' ? anthropicThinkingControls : compatibleThinkingControls
}

export function thinkingLevelLabel(level: ThinkingLevel, mode: ThinkingCapabilityInfo['mode'] = 'levels'): string {
  if (mode === 'toggle') return level === 'off' ? '关闭' : '开启'
  return levelLabels[level]
}

export function thinkingLevelCompact(level: ThinkingLevel | null, mode: ThinkingCapabilityInfo['mode']): string {
  if (level === null) return '默认'
  if (mode === 'toggle') return level === 'off' ? '关' : '开'
  return compactLevelLabels[level]
}

export function thinkingDefaultSummary(level: ThinkingLevel | null, mode: ThinkingCapabilityInfo['mode']): string {
  return level === null ? '服务端默认' : thinkingLevelLabel(level, mode)
}

export function thinkingCapabilitySummary(info: ThinkingCapabilityInfo): string {
  const origin = sourceLabels[info.source]
  if (info.source === 'custom') return info.supported
    ? '未匹配到协议。暂按 OpenAI reasoning_effort 处理，未验证接口支持。'
    : '未匹配到协议，无法确认此模型是否支持思考控制。'
  if (!info.supported) return `${origin} · ${shortProtocolLabels[info.protocol]}`
  const levels = info.levels.map((level) => thinkingLevelLabel(level, info.mode)).join(' / ')
  return `${origin} · ${shortProtocolLabels[info.protocol]}（${levels}）`
}

export function showComposerThinking(thinking: SessionThinkingState | null): boolean {
  if (!thinking) return false
  return thinking.capability.supported
    || thinking.modelDefault !== null
    || thinking.sessionOverride !== null
    || thinking.issue !== null
}

export function describeThinkingOverride(override: SessionThinkingLevel | null, modelDefault: ThinkingLevel | null, mode: ThinkingCapabilityInfo['mode']): string {
  if (override === null) return `跟随模型默认（${thinkingDefaultSummary(modelDefault, mode)}）`
  if (override === 'auto') return '跟随服务端默认（本会话覆盖）'
  return `${thinkingLevelLabel(override, mode)}（本会话覆盖）`
}
