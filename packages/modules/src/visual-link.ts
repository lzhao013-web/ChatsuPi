import { z } from 'zod'
import type { ModuleDefinition } from '@chatsupi/core/modules'
import { evaluateVisuals, visualDesignSchema, type VisualDesign } from '@chatsupi/core/visuals'

export const visualLink: ModuleDefinition<{ design: VisualDesign }> = {
  moduleId: 'visual-link', name: '视觉联动', version: '1.0.0', configVersion: 1, scenePolicy: 'separate', repeatable: false,
  defaultConfig: { design: { scenes: [], rules: [] } },
  configSchema: z.strictObject({ design: visualDesignSchema }),
  editor: {
    category: 'content', description: '根据公开字段切换单聊立绘、背景、配色和动态效果。只在本机计算，不请求模型。',
    fields: [{ key: 'design', kind: 'visual-design', label: '视觉联动' }], hints: [], variables: [],
  },
  contributeVisuals: ({ design }, { content, imageLibrary }) => content && evaluateVisuals(design, imageLibrary ?? [], content.read),
}
