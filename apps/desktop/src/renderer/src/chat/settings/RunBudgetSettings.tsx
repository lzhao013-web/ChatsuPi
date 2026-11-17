import type { GlobalConfiguration, RunBudget } from '@chatsupi/core/configuration'

export function RunBudgetSettings({ config, change }: { config: GlobalConfiguration; change: (config: GlobalConfiguration) => void }) {
  const update = (field: keyof RunBudget, value: string) => {
    const runBudget = { ...config.runBudget }
    if (value === '') delete runBudget[field]
    else runBudget[field] = field === 'requests' || field === 'calls' ? Number(value) : Math.round(Number(value) * 1000)
    const next = { ...config }
    if (Object.keys(runBudget).length) next.runBudget = runBudget
    else delete next.runBudget
    change(next)
  }
  return <>
    <section className="settings-section" aria-label="每次运行总预算">
      <h4>每次运行的总预算</h4>
      <p className="settings-description">每次运行独立计数。留空即不限制，长任务可能持续产生费用，可随时停止。</p>
      <div className="settings-field-grid">
        <label>模型请求上限（次）<input type="number" min={1} step={1} placeholder="不限制" value={config.runBudget?.requests ?? ''} onChange={(event) => update('requests', event.target.value)} /></label>
        <label>工具调用上限（次）<input type="number" min={1} step={1} placeholder="不限制" value={config.runBudget?.calls ?? ''} onChange={(event) => update('calls', event.target.value)} /></label>
        <label>运行时间上限（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.milliseconds === undefined ? '' : config.runBudget.milliseconds / 1000} onChange={(event) => update('milliseconds', event.target.value)} /></label>
      </div>
    </section>
    <section className="settings-section" aria-label="单次操作超时">
      <h4>单次操作超时</h4>
      <p className="settings-description">分别限制一次模型请求和一次工具执行，留空即不限制。</p>
      <div className="settings-field-grid">
        <label>单次模型请求超时（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.requestMilliseconds === undefined ? '' : config.runBudget.requestMilliseconds / 1000} onChange={(event) => update('requestMilliseconds', event.target.value)} /></label>
        <label>单工具执行超时（秒）<input type="number" min={0.001} max={2147483.647} step={0.001} placeholder="不限制" value={config.runBudget?.toolMilliseconds === undefined ? '' : config.runBudget.toolMilliseconds / 1000} onChange={(event) => update('toolMilliseconds', event.target.value)} /></label>
      </div>
      <p className="hint">不设置超时可能一直等待，可手动停止。远端服务或网络仍可能自行断开连接。</p>
    </section>
    <details className="settings-details">
      <summary>计数与超时规则</summary>
      <div className="grid gap-3 pt-3">
        <p>模型请求包含工具执行后的继续请求。工具调用按进入处理计数，包含拒绝、失败或取消的调用，批量调用逐个计数。运行时间包含等待授权。</p>
        <p>启用任意预算后，每次模型请求都会附带上限和当前用量。时间仅为请求发出时的快照。超限会报告具体原因，已发生的工具操作不会回滚。</p>
        <p>模型请求超时包含等待响应和流式输出，每次请求重新计时。工具执行超时从实际执行开始，不包含等待授权。手动停止和总运行预算仍有效。</p>
      </div>
    </details>
  </>
}
