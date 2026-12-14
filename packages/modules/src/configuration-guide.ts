import { z } from 'zod'
import type { ToolContribution } from '@chatsupi/core/modules'
import { statusAssemblySchema } from '@chatsupi/core/status-panel'
import { guideTopics } from './configuration-guide-topics'
import { parseToolArguments } from './tool-arguments'

const args = z.strictObject({
  topic: z.string().trim().min(1).optional().describe('目录中的主题 ID。'),
  query: z.string().trim().min(1).optional().describe('关键词或工具名，多个词用空格分隔。'),
}).refine(a => !a.topic || !a.query, 'topic 和 query 只需提供一项。')

function lookup({ topic, query }: z.infer<typeof args>) {
  // 大型面板契约只在明确请求本主题时生成，目录和关键词检索只返回索引信息。
  if (topic === 'panel-schema') return z.toJSONSchema(statusAssemblySchema, { io: 'input' })
  const page = guideTopics.find(item => item.topic === topic)
  if (page) return { topic: page.topic, title: page.title, content: page.lines.join('\n') }

  const terms = (query ?? topic)?.toLowerCase().split(/\s+/)
  if (terms) {
    const matches = (text: string) => {
      const normalized = text.toLowerCase()
      return terms.every(term => normalized.includes(term))
    }
    const results = guideTopics.flatMap(({ topic, title, keywords, lines }) => {
      const heading = `${topic} ${title} ${keywords}`
      if (!matches(`${heading} ${lines.join('\n')}`)) return []
      const rank = matches(`${topic} ${title}`) ? 2 : matches(heading) ? 1 : 0
      return [{ rank, topic, title, excerpt: lines.find(matches) ?? lines[0] }]
    })
    if (results.length) {
      results.sort((a, b) => b.rank - a.rank)
      const topics = results.slice(0, 6).map(({ topic, title, excerpt }) => ({ topic, title, excerpt }))
      return { topics, hint: `展示 ${topics.length}/${results.length} 个匹配主题。摘要不足时再用 topic 查阅最相关的一项。` }
    }
  }
  return { topics: guideTopics.map(({ topic, title }) => ({ topic, title })),
    hint: terms ? '未找到匹配项，请换用更短的关键词或以下主题 ID。' : '用 topic 查阅全文，或用 query 搜索。' }
}

export const configurationGuide: ToolContribution = {
  toolId: 'lookup-guide', scope: async () => '仅查阅内置产品指南，不读取用户数据',
  tool: {
    name: 'lookup_guide', label: '查阅 ChatsuPi 指南',
    description: '仅在缺少产品知识时查阅。已知主题直接用 topic，如 session-overrides、memory、panel-design、panel-schema（面板完整参数）。未知主题用 query 搜索，空参数列目录。',
    parameters: z.toJSONSchema(args, { io: 'input' }),
    approvalPolicy: () => 'automatic',
    execute: async (_call, raw) => ({ content: [{ type: 'text', text: JSON.stringify(lookup(parseToolArguments(args, raw))) }], details: undefined }),
  },
}
