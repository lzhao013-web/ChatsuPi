import { contentRefKey, type ContentItem } from '@chatsupi/core/entity-content'
import { acceptsCondition, operatorLabels, visualAssets, visualKeys, visualLabels, visualOptions, type VisualDesign, type VisualLook, type VisualTrialData } from '@chatsupi/core/visuals'

export function visualSummary(design: VisualDesign, fields: ContentItem[] | undefined, library: VisualTrialData['library']) {
  const inputs = new Map(fields?.map(item => [contentRefKey(item.ref), item]))
  const images = new Map(visualAssets(library).map(a => [a.id, a.name]))
  const scenes = new Map(design.scenes.map(scene => [scene.name, scene]))
  const references = new Map<string, number>()
  for (const rule of design.rules) if (rule.scene) references.set(rule.scene, (references.get(rule.scene) ?? 0) + 1)

  function lookSummary(look: VisualLook) {
    const missing: string[] = []
    const text = visualKeys.flatMap(key => {
      if (look[key] === undefined) return []
      const label = visualLabels[key]
      if (key === 'background' || key === 'portrait') {
        const name = images.get(look[key].$image)
        if (name === undefined) missing.push(label)
        return [`${label}：${name ?? '素材不可用'}`]
      }
      const value = key === 'palette' ? Object.values(look.palette!).join(' / ')
        : Object.entries(visualOptions[key]).find(([id]) => id === look[key])?.[1]
      return [`${label}：${value}`]
    }).join(' · ')
    return { text, issue: missing.length ? `${missing.join('、')}素材不可用` : undefined }
  }
  return {
    scene(scene: VisualDesign['scenes'][number]) {
      const count = references.get(scene.name) ?? 0, look = lookSummary(scene.set)
      return {
        summary: `${count ? `${count} 条引用` : '未引用'} · ${look.text || '未设置画面'}`, referenced: count > 0,
        issue: look.issue ?? (!look.text ? '请设置至少一项变化' : undefined),
      }
    },
    rule(rule: VisualDesign['rules'][number]) {
      const scene = rule.scene ? scenes.get(rule.scene) : undefined
      const look = lookSummary({ ...scene?.set, ...rule.set })
      const issues: string[] = []
      if (!rule.name.trim()) issues.push('请填写规则名称')
      if (rule.scene && !scene) issues.push('方案不存在')
      if (!rule.scene && !look.text) issues.push('请选择方案或设置至少一项变化')
      if (look.issue) issues.push(look.issue)
      const conditions = rule.when.map(test => {
        const field = inputs.get(contentRefKey(test.ref)), label = field?.label ?? test.ref.key
        if (fields && (!field || !acceptsCondition(field.kind, test))) issues.push(`${label}需重新绑定`)
        const value = typeof test.value === 'boolean' ? test.value ? '是' : '否' : test.value
        return `${label} ${operatorLabels[test.op]} ${value}`
      })
      return {
        summary: `${conditions.join('，且 ') || '始终生效'}${rule.scene ? ` → ${rule.scene}` : ''}`,
        detail: look.text, issue: issues.join(' · '), keywords: rule.when.map(test => test.ref.key),
      }
    },
  }
}
