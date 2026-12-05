import { ToolError } from '@chatsupi/core/modules'
import { maxImageImportBytes } from '@chatsupi/core/appearance'
import type { HttpDownload } from '@chatsupi/modules'

export interface RemoteImageDeps { download: HttpDownload; import: (bytes: Uint8Array) => string }

/** 只接受公开地址的 PNG 或 JPEG，导入仍走本机素材的同一套校验与尺寸限制。 */
export async function importRemoteImage(url: string, signal: AbortSignal, deps: RemoteImageDeps, onProgress?: (loaded: number, total: number | null) => void): Promise<string> {
  const response = await deps.download({ url, signal, maxBytes: maxImageImportBytes, ...(onProgress && { onProgress }) })
  if (response.status < 200 || response.status >= 300) throw new ToolError(`图片地址返回 HTTP ${response.status}，未导入。`)
  const type = response.contentType.split(';')[0].trim().toLowerCase()
  if (type && type !== 'image/png' && type !== 'image/jpeg') throw new ToolError('该地址返回的不是 PNG 或 JPEG 图片。WebP 或其他格式请从本机选择。')
  return deps.import(response.bytes)
}
