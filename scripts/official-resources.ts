import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { entityFileLimit, entityFileSchema, sceneFileSchema } from '@chatsupi/core/exchange'
import { catalogLimit, digest, officialCatalog, officialRepository, officialTag, resourceFilename, resourceId, resourceMetadata } from '../apps/desktop/src/shared/official-resources'

const root = 'examples/official', output = 'out/official', index = join(root, 'catalog.json')
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))
const source = z.strictObject({ content: z.record(z.string(), z.unknown()), images: z.record(z.uuid(), digest) })
const schema = { entity: entityFileSchema, scene: sceneFileSchema }
const imagePath = (hash: string) => join(root, 'media', `${hash}.png`)
const sourcePath = (id: string) => join(root, 'sources', `${id}.json`)

function split(id: string, file: string, expectedHash?: string) {
  resourceId.parse(id)
  if (!file) throw new Error('用法：bun run resources:split <资源 ID> <分享文件路径>')
  const data = readFileSync(file)
  if (expectedHash && sha(data) !== expectedHash) throw new Error(`下载文件与目录中的 SHA-256 不符：${file}`)
  const raw = z.object({ format: z.enum(['chatsupi.entity', 'chatsupi.scene']), content: z.object({ images: z.record(z.uuid(), z.string()) }).passthrough() }).passthrough().parse(JSON.parse(data.toString('utf8')))
  const kind = raw.format === 'chatsupi.entity' ? 'entity' : 'scene'
  schema[kind].parse(raw)
  const { images, ...content } = raw.content
  if (content.recordings) throw new Error('官方资源不收录私人参考录音。')
  mkdirSync(join(root, 'media'), { recursive: true })
  mkdirSync(join(root, 'sources'), { recursive: true })
  for (const [key, base64] of Object.entries(images)) {
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.toString('base64') !== base64 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new Error(`无效的 PNG：${key}`)
    images[key] = sha(bytes)
    const path = imagePath(images[key])
    if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx' })
    else if (!readFileSync(path).equals(bytes)) throw new Error(`素材内容不符：${path}`)
  }
  if (!expectedHash) writeFileSync(sourcePath(id), json({ content, images }))
  console.log(`${id}：拆出 ${Object.keys(images).length} 张图片，原文件未修改。`)
}

function restore(directory: string) {
  const catalog = officialCatalog.parse(read(index))
  for (const item of catalog.items) {
    if (!('planned' in item)) split(item.id, join(directory, resourceFilename(item)), item.sha256)
  }
}

function pack() {
  const input = z.strictObject({ version: z.literal(1), items: z.array(z.record(z.string(), z.unknown())) }).parse(read(index))
  mkdirSync(output, { recursive: true })
  const items = input.items.map(entry => {
    if (entry.planned) return entry
    const { bytes: previousSize, sha256: previousHash, ...fields } = entry
    const item = resourceMetadata.parse(fields)
    const { content, images } = source.parse(read(sourcePath(item.id)))
    if (content.recordings || content.images || content.name !== item.name) throw new Error(`请检查 ${item.id} 的名称或媒体字段。`)
    for (const [id, hash] of Object.entries(images)) {
      if (!existsSync(imagePath(hash))) throw new Error(`缺少 ${item.name} 的图片 ${hash}。请从原始分享文件拆分，或按 examples/official/README.md 恢复素材。`)
      const bytes = readFileSync(imagePath(hash))
      if (sha(bytes) !== hash) throw new Error(`素材损坏：${imagePath(hash)}`)
      images[id] = bytes.toString('base64')
    }
    const file = { format: `chatsupi.${item.kind}`, version: 1, content: { ...content, images } }
    schema[item.kind].parse(file)
    const bytes = Buffer.from(JSON.stringify(file))
    if (bytes.length > entityFileLimit) throw new Error(`${item.name} 超过 128 MiB。`)
    const sha256 = sha(bytes), filename = resourceFilename(item)
    if (previousHash && (previousHash !== sha256 || previousSize !== bytes.length)) console.log(`内容变化：${item.name}，发布前请确认已更新资源版本。`)
    writeFileSync(join(output, filename), bytes)
    console.log(filename, bytes.length, sha256)
    return { ...item, bytes: bytes.length, sha256 }
  })
  const bundled = officialCatalog.parse({ version: 1, items })
  const release = officialCatalog.parse({ version: 1, items: bundled.items.map(item => 'planned' in item ? item : {
    ...item, cover: 'data:image/webp;base64,' + readFileSync(join(root, 'covers', `${item.id}.webp`), 'base64'),
  }) })
  const manifest = json(release)
  if (Buffer.byteLength(manifest) > catalogLimit) throw new Error('缩略图与目录总计不能超过 1 MiB。')
  writeFileSync(join(output, 'catalog.json'), manifest)
  writeFileSync(index, json(bundled))
  return bundled.items.flatMap(item => 'planned' in item ? [] : [{ file: resourceFilename(item), sha256: item.sha256 }])
}

// 只发布本次清单显式列出的文件。旧客户端仍能下载自己目录中列出的旧版本。
function publish() {
  if (process.argv[3] !== '--confirm') throw new Error(`请先核对公开内容和仓库 ${officialRepository}，用 --confirm 确认发布。`)
  const gh = (...args: string[]) => execFileSync('gh', args, { encoding: 'utf8' }).trim()
  const repo = ['-R', officialRepository]
  if (gh('repo', 'view', officialRepository, '--json', 'visibility', '-q', '.visibility') !== 'PUBLIC') throw new Error('下载仓库不是公开仓库。未上传文件，也不会修改仓库权限。')
  const files = pack()
  const catalog = join(output, 'catalog.json')
  const releases = `repos/${officialRepository}/releases`
  const tags = gh('api', `${releases}?per_page=100`, '--paginate', '--jq', '.[].tag_name').split(/\r?\n/)
  if (!tags.includes(officialTag)) {
    gh('release', 'create', officialTag, ...repo, '--latest=false', '--title', 'ChatsuPi 官方资源', '--notes', '在应用的「官方资源」里下载并导入，也可以手动下载实体或场景 JSON。', ...files.map(f => join(output, f.file)), catalog)
  } else {
    const assets: { name: string; digest: string | null }[] = JSON.parse(gh('api', `${releases}/tags/${officialTag}`, '--jq', '.assets | map({name,digest})'))
    const pending = files.filter(({ file, sha256 }) => {
      const existing = assets.find(asset => asset.name === file)
      if (existing && existing.digest !== `sha256:${sha256}`) throw new Error(`${file} 已发布且摘要不同或不可用，请提高版本号。`)
      return !existing
    })
    for (const { file } of pending) gh('release', 'upload', officialTag, ...repo, join(output, file))
    gh('release', 'upload', officialTag, ...repo, catalog, '--clobber')
  }
  console.log(`已发布到 https://github.com/${officialRepository}/releases/tag/${officialTag}`)
}

switch (process.argv[2]) {
  case 'split': split(process.argv[3], process.argv[4]); break
  case 'restore': restore(process.argv[3] ?? output); break
  case 'pack': pack(); break
  case 'publish': publish(); break
  default: throw new Error('请选择 split、restore、pack 或 publish。')
}
