import { createHash, randomUUID } from 'node:crypto'
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

interface FontAsset {
  name: string
  file: string
  license: string
  url: string
  sha256: string
  deflateRange?: { start: number; end: number; size: number }
}

const fonts: FontAsset[] = [
  {
    name: 'MiSans VF 4.009', file: 'misans/MiSansVF.ttf', license: 'misans/MiSans-License.pdf',
    url: 'https://hyperos.mi.com/font-download/MiSans.zip',
    // 官方 ZIP 中 MiSans/可变字体/MiSansVF.ttf 的压缩数据区间，避免下载整个多字重归档。
    deflateRange: { start: 213458546, end: 227869175, size: 20093424 },
    sha256: '0ddef90648998900175cfdca9a6f087a2544c182f130b0ad4f7e94a03a115e79',
  },
  {
    name: '霞鹜文楷 1.530', file: 'lxgw-wenkai/LXGWWenKai-Regular.ttf', license: 'lxgw-wenkai/OFL.txt',
    url: 'https://github.com/lxgw/LxgwWenKai/releases/download/v1.530/LXGWWenKai-Regular.ttf',
    sha256: '2d73eea94ad808999d90c0000c239a84a33b09d4bc6ab6c5b8bbf1eda8a7fc8b',
  },
  {
    name: 'JetBrains Mono 2.304', file: 'jetbrains-mono/JetBrainsMono-Regular.woff2', license: 'jetbrains-mono/OFL.txt',
    url: 'https://raw.githubusercontent.com/JetBrains/JetBrainsMono/v2.304/fonts/webfonts/JetBrainsMono-Regular.woff2',
    sha256: 'a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2',
  },
]

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function prepareFont(publicDir: string, font: FontAsset) {
  const target = join(publicDir, 'fonts', font.file)
  await access(join(publicDir, 'fonts', font.license))
  try {
    if (digest(await readFile(target)) === font.sha256) return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  console.log(`正在准备字体：${font.name}`)
  const range = font.deflateRange
  const response = await fetch(font.url, {
    headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
    signal: AbortSignal.timeout(180_000),
  })
  if (!response.ok || (range && response.status !== 206)) {
    await response.body?.cancel()
    throw new Error(`字体源未返回所需文件或区间（HTTP ${response.status}）`)
  }
  const data = Buffer.from(await response.arrayBuffer())
  const bytes = range ? inflateRawSync(data, { maxOutputLength: range.size }) : data
  if (digest(bytes) !== font.sha256) throw new Error('SHA-256 与锁定版本不符，未采用下载文件')

  // 在 public 之外暂存，避免并行构建或开发服务器读到未完成的文件。
  const temp = join(publicDir, '..', `.font-${randomUUID()}.tmp`)
  try {
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, target)
  } finally {
    await rm(temp, { force: true })
  }
}

export async function prepareFonts(publicDir: string) {
  await Promise.all(fonts.map(async (font) => {
    try { await prepareFont(publicDir, font) }
    catch (error) {
      throw new Error(`无法准备 ${font.name}（${font.file}）：${error instanceof Error ? error.message : error}。请检查字体许可文件、网络或官方来源后重试。`, { cause: error })
    }
  }))
}
