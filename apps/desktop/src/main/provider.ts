import type { ModelFailureDiagnostic } from '@chatsupi/core/pi'
import type { ProviderSettings } from '@chatsupi/core/model'

export function logModelFailure(target: ProviderSettings, diagnostic: ModelFailureDiagnostic, proxied = false): void {
  console.error(`[ChatsuPi 模型请求失败] ${JSON.stringify({ provider: target.kind, model: target.modelId, ...(proxied ? { network: 'proxy' } : {}), ...diagnostic })}`)
}
