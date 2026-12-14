import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { EntityFile } from '../packages/core/src/contracts/exchange'
import { statusPanelImportLimit, statusPanelModuleId, statusPanelSchema, type StatusAction, type StatusPanel } from '../packages/core/src/contracts/status-panel'
import { chapters, courseOrder } from '../apps/desktop/src/renderer/src/chat/practice-course'

// 操作向导实体和可独立导入的状态面板共用同一份课程。
const css = readFileSync(new URL('./practice-panel.css', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll("'", '&#39;')
const when = (title: string) => ({ field: 'step', op: 'eq' as const, value: title })
const condition = (title: string) => `data-when='${escape(JSON.stringify(when(title)))}'`

function target(step: typeof courseOrder[number]) {
  const task = 'task' in step ? step.task : [step.instruction, step.example && `示例：${step.example}`, step.result, step.caution,
    `${step.question} ${step.help}`, ...step.alternatives?.map(([question, help]) => `${question}：${help}`) ?? []].filter(Boolean).join('\n')
  return [{ field: 'step', value: step.title }, { field: 'task', value: task }]
}

export function practicePanel(): StatusPanel {
  const actions: StatusAction[] = []
  const articles = courseOrder.map((step, i) => {
    const { id, title } = step
    actions.push({ id: `go_${id}`, label: title, effect: { kind: 'status.change', changes: target(step) } })
    if ('task' in step) return `<article ${condition(title)}><h3>${title}</h3></article>`
    const { chapter, index } = step
    const requirements = [{ when: when(title), reason: '先在目录中打开这一步' }]
    if (step.example) actions.push({ id: `fill_${id}`, label: '填入示例', requirements, effect: { kind: 'chat.draft', text: step.example } })
    actions.push({ id: `pass_${id}`, label: `完成「${title}」`, requirements, effect: { kind: 'status.change',
      changes: [{ field: chapter.id, append: title }, ...target(courseOrder[i + 1])] } })
    return `<article ${condition(title)}>
<header><span>${chapter.optional ? '选修' : '入门'} · ${chapter.title}</span><span>第 ${index + 1} / ${chapter.steps.length} 步</span></header>
<h3>${escape(title)}</h3>
<p>${escape(step.instruction)}</p>
${step.example ? `<blockquote>${escape(step.example)}</blockquote>` : ''}
<p class="result">${escape(step.result)}</p>
${step.caution ? `<aside>${escape(step.caution)}</aside>` : ''}
${[[step.question, step.help], ...step.alternatives ?? []].map(([question, help]) => `<details name="help"><summary>${escape(question)}</summary><p>${escape(help)}</p></details>`).join('\n')}
</article>`
  })
  return statusPanelSchema.parse({
    fields: [
      ...target(courseOrder[0]).map(({ field, value }) => ({ id: field, label: field === 'step' ? '当前练习' : '本步操作与答疑', kind: 'text', initial: value, model: false })),
      ...chapters.map(({ id, title }) => ({ id, label: `${title}已完成`, kind: 'list', initial: [], model: false })),
    ],
    actions,
    html: `${articles.join('\n')}
<details class="catalog"><summary>课程目录</summary></details>
<panel-actions source="fixed"></panel-actions>`,
    css,
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const panel = practicePanel()
  const output = JSON.stringify(panel, null, 2) + '\n'
  if (Buffer.byteLength(output) > statusPanelImportLimit) throw new Error('课程导航文件超出面板导入上限')

  const entityUrl = new URL('../examples/entities/ChatsuPi操作向导.chatsupi.entity.json', import.meta.url)
  const entity: EntityFile = JSON.parse(readFileSync(entityUrl, 'utf8'))
  const navigation = entity.content.modules.find(item => item.moduleId === statusPanelModuleId)
  if (!navigation) throw new Error('操作向导缺少状态面板模块')
  const { html, css, ...behavior } = panel
  const style = { id: '06ac6bf7-7142-4c5f-b998-1c62155c0f97', name: navigation.name, html, css }
  navigation.config.styleId = style.id
  entity.content.statusPanels = [{ id: '388572d6-a098-4729-951c-90779184c233', ...behavior, styles: [style] }]

  writeFileSync(entityUrl, JSON.stringify(entity, null, 2) + '\n')
  writeFileSync(new URL('../examples/entities/操作向导练习/课程导航.json', import.meta.url), output)
}
