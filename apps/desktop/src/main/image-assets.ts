import { nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { imageAssetIdSchema, maxImageImportBytes } from '@chatsupi/core/appearance'

export class ImageAssets {
  private readonly directory: string
  constructor(dataDirectory: string) { this.directory = join(dataDirectory, 'assets', 'images') }
  private file(id: string): string { return join(this.directory, `${imageAssetIdSchema.parse(id).toLowerCase()}.png`) }
  read(id: string): Buffer { return readFileSync(this.file(id)) }
  assertExists(id: string): void {
    if (!existsSync(this.file(id))) throw new Error('图片素材不存在，请重新选择图片或移除引用。')
  }
  import(input: unknown): string {
    if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > maxImageImportBytes) throw new Error('请选择不超过 16 MiB 的 PNG、JPEG 或 WebP 图片。')
    const bytes = Buffer.from(input)
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    if (!png && !jpeg) throw new Error('仅支持 PNG 或 JPEG 编码，不接受 SVG 或其他文件。WebP 请通过图片选择器导入。')
    let image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new Error('图片无法解码，请选择完整的 PNG、JPEG 或 WebP。')
    const { width, height } = image.getSize()
    if (width > 8192 || height > 8192 || width * height > 32_000_000) throw new Error('图片尺寸过大，请使用边长不超过 8192 像素、总计不超过 3200 万像素的图片。')
    const longest = Math.max(width, height)
    if (longest > 4096) image = image.resize({ width: Math.max(1, Math.round(width * 4096 / longest)), height: Math.max(1, Math.round(height * 4096 / longest)), quality: 'best' })
    const id = randomUUID(), destination = this.file(id), temporary = `${destination}.pending`
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    try {
      writeFileSync(temporary, image.toPNG(), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, destination)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
    return id
  }
  response(request: Request): Response {
    const url = new URL(request.url)
    const match = /^\/([0-9a-f-]{36})\.png$/i.exec(url.pathname)
    if (request.method !== 'GET' || url.host !== 'local' || url.username || url.password || url.search || url.hash || !match || !imageAssetIdSchema.safeParse(match[1]).success) return new Response(null, { status: 404 })
    try {
      return new Response(new Uint8Array(readFileSync(this.file(match[1]))), { headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable', 'access-control-allow-origin': '*' } })
    } catch (error) {
      return new Response(null, { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500 })
    }
  }
}
