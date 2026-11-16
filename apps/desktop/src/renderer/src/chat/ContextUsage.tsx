import type { ChatState } from '@chatsupi/core/chat-contracts'

const number = (value: number) => value.toLocaleString('en-US')
const sourceNames = {
  manual: '手动配置',
  'pi-endpoint': 'Pi 模型目录 · 已匹配接口',
  'pi-model-id': 'Pi 模型目录参考 · 按模型 ID 匹配，中转服务的实际限制可能不同',
  unknown: '目录中没有对应模型，可在全局设置的模型能力中填写',
  ambiguous: '同名模型在不同平台的窗口不同，可在全局设置的模型能力中填写实际值',
}

export function ContextUsage({ state }: { state: ChatState }) {
  const context = state.contextUsage
  if (!context) return null
  const latest = state.runSteps.at(-1)
  const usage = latest?.usage
  const input = context.estimatedInputTokens
  const capacity = context.contextWindow
  const percent = capacity && input !== null ? input / capacity * 100 : null
  return <details className={`context-usage ${percent !== null && percent >= 90 ? 'near-capacity' : ''}`} data-testid="context-usage">
    <summary>上下文 {input === null ? '估算不可用' : `≈ ${number(input)}`} / {capacity === null ? '窗口未知' : `${number(capacity)} Token`}</summary>
    {percent !== null && <meter aria-label="估算上下文占用" min={0} max={100} value={Math.min(percent, 100)} />}
    <p>窗口来源：{sourceNames[context.source]}</p>
    <p>已保存输入的估算，含工具定义；不含未发送草稿、运行预算提示和输出预留。</p>
    {latest && <p>最近已完成请求 · 步骤 {latest.sequence}{usage ? `：输入 ${number(usage.input)} · 输出 ${number(usage.output)} Token` : '：接口未返回用量'}</p>}
    {usage && <p>缓存读取 {number(usage.cacheRead)} · 缓存写入 {number(usage.cacheWrite)}{usage.reasoning === undefined ? '' : ` · 思考 ${number(usage.reasoning)}（已计入输出）`}</p>}
    {!latest && <p>尚无请求用量。</p>}
  </details>
}
