import { useMemo } from 'react'
import { comfyModelSlots } from '@chatsupi/core/illustration'
import { MediaModelDiscovery } from './MediaModelDiscovery'

export function ComfyWorkflowModels({ port, workflow, change }: { port: number; workflow: string; change: (json: string) => void }) {
  const slots = useMemo(() => comfyModelSlots(workflow), [workflow])
  if (!slots.length) return null
  return <details><summary>工作流模型 · {slots.length} 个输入</summary><div className="mt-2 grid gap-3">
    {slots.map(({ nodeId, nodeClass, field, current }) => <div key={JSON.stringify([port, nodeId, nodeClass, field])} className="grid gap-1" role="group" aria-label={`节点 ${nodeId} · ${field}`}>
      <strong>节点 {nodeId} · {nodeClass} · {field}</strong><span className="hint break-all">{current || '未选择模型文件'}</span>
      <MediaModelDiscovery target={{ kind: 'drawing', provider: 'comfy', port, nodeClass, field }} current={current} name={`节点 ${nodeId} · ${field}`} pendingKey={false} choose={file => {
        const graph = JSON.parse(workflow)
        graph[nodeId].inputs[field] = file
        change(JSON.stringify(graph, null, 2))
      }} />
    </div>)}
  </div></details>
}
