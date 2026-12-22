import { nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { imageAssetIdSchema, maxImageImportBytes } from '@chatsupi/core/appearance'
import { maxDrawingBytes, maxDrawingPixels, maxDrawingSide } from '@chatsupi/core/illustration'

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const storedImageMaxSide = 4096

export class ImageAssets {
  private readonly directory: string
  constructor(dataDirectory: string) { this.directory = join(dataDirectory, 'assets', 'images') }
  private file(id: string): string { return join(this.directory, `${imageAssetIdSchema.parse(id).toLowerCase()}.png`) }
  read(id: string): Buffer { return readFileSync(this.file(id)) }
  readAsync(id: string): Promise<Buffer> { return readFile(this.file(id)) }
  private original(id: string, ext: 'jpg' | 'png') { return `${this.file(id)}.original.${ext}` }
  exportSource(id: string) {
    for (const ext of ['jpg', 'png'] as const) {
      const path = this.original(id, ext)
      if (existsSync(path)) return { path, ext }
    }
    return { path: this.file(id), ext: 'png' as const }
  }
  copyTo(id: string, destination: string): Promise<void> { return copyFile(this.exportSource(id).path, destination) }
  assertExists(id: string): void {
    if (!existsSync(this.file(id))) throw new Error('图片素材不存在，请重新选择图片或移除引用。')
  }
  modifiedAt(id: string): number | null {
    const info = statSync(this.file(id), { throwIfNoEntry: false })
    return info?.isFile() ? info.mtimeMs : null
  }
  remove(id: string): boolean {
    const path = this.file(id)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return false
    for (const ext of ['jpg', 'png'] as const) rmSync(this.original(id, ext), { force: true })
    rmSync(path)
    return true
  }
  private decodePng(bytes: Buffer) {
    const png = bytes.subarray(0, 8).equals(pngSignature)
    const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    if (!png && !jpeg) throw new Error('仅支持 PNG 或 JPEG 编码，不接受 SVG 或其他文件。WebP 请通过图片选择器导入。')
    const checkDimensions = (width: number, height: number) => {
      if (width > maxDrawingSide || height > maxDrawingSide || width * height > maxDrawingPixels) throw new Error('图片尺寸过大，请使用边长不超过 8192 像素、总计不超过 3200 万像素的图片。')
    }
    if (png && bytes.length >= 24) checkDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
    let image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new Error('图片无法解码，请选择完整的 PNG、JPEG 或 WebP。')
    const { width, height } = image.getSize()
    checkDimensions(width, height)
    const longest = Math.max(width, height)
    if (longest > storedImageMaxSide) image = image.resize({ width: Math.max(1, Math.round(width * storedImageMaxSide / longest)), height: Math.max(1, Math.round(height * storedImageMaxSide / longest)), quality: 'best' })
    return { png: image.toPNG(), originalSize: { width, height } }
  }
  import(input: unknown): string {
    if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > maxImageImportBytes) throw new Error('请选择不超过 16 MiB 的 PNG、JPEG 或 WebP 图片。')
    const { png } = this.decodePng(Buffer.from(input))
    const id = randomUUID()
    this.writePng(id, png)
    return id
  }
  async importDrawing(input: Buffer) {
    if (!input.length || input.length > maxDrawingBytes) throw new Error('绘图结果为空或超过 64 MiB。')
    const { png, originalSize } = this.decodePng(input)
    const id = randomUUID()
    const destination = this.file(id), temporary = `${destination}.pending`
    // 展示和外发使用规范化 PNG，只有另存原图时读取服务返回的原始字节。
    const original = png.equals(input) ? null : this.original(id, input[0] === 255 ? 'jpg' : 'png')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    try {
      await writeFile(temporary, png, { flag: 'wx', mode: 0o600 })
      if (original) await writeFile(original, input, { flag: 'wx', mode: 0o600 })
      await rename(temporary, destination)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      if (original) await rm(original, { force: true }).catch(() => undefined)
      throw error
    }
    return { id, originalSize }
  }
  private writePng(id: string, png: Buffer): void {
    const destination = this.file(id), temporary = `${destination}.pending`
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    try {
      writeFileSync(temporary, png, { flag: 'wx', mode: 0o600 })
      renameSync(temporary, destination)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }
  restoreEntityImages(images: Record<string, string>): void {
    const written: string[] = []
    try {
      for (const [id, encoded] of Object.entries(images)) {
        const bytes = Buffer.from(encoded, 'base64')
        if (bytes.length < 24 || bytes.toString('base64') !== encoded || !bytes.subarray(0, 8).equals(pngSignature) || bytes.toString('ascii', 12, 16) !== 'IHDR'
          || bytes.readUInt32BE(16) > storedImageMaxSide || bytes.readUInt32BE(20) > storedImageMaxSide) throw new Error('实体文件包含无效或尺寸过大的 PNG 素材。')
        const image = nativeImage.createFromBuffer(bytes)
        if (image.isEmpty()) throw new Error('实体文件中的图片无法解码。')
        this.writePng(id, image.toPNG())
        written.push(this.file(id))
      }
    } catch (error) {
      for (const path of written) rmSync(path, { force: true })
      throw error
    }
  }
  async response(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const match = /^\/([0-9a-f-]{36})\.png$/i.exec(url.pathname)
    if (request.method !== 'GET' || url.host !== 'local' || url.username || url.password || url.search || url.hash || !match || !imageAssetIdSchema.safeParse(match[1]).success) return new Response(null, { status: 404 })
    try {
      return new Response(new Uint8Array(await readFile(this.file(match[1]))), { headers: { 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=31536000, immutable', 'access-control-allow-origin': '*' } })
    } catch (error) {
      return new Response(null, { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500 })
    }
  }
}
