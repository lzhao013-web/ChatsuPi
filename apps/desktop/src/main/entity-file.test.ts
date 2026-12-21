import { mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { entityFileSchema, type EntityFile } from '@chatsupi/core/exchange'
import { sanitizeExportName, writeNativeJsonFile } from './entity-file'

vi.mock(import('node:fs/promises'), async importOriginal => {
  const fs = await importOriginal()
  return { ...fs, open: vi.fn(fs.open) }
})

async function expectExportClosed() {
  const handle = await vi.mocked(open).mock.results[0].value
  expect(handle.fd, '导出结束时 FileHandle 应已关闭，不能留给垃圾回收器再次关闭').toBe(-1)
}

const imageA = '11111111-1111-4111-8111-111111111111'
const imageB = '22222222-2222-4222-8222-222222222222'
const voiceA = '33333333-3333-4333-8333-333333333333'

describe('实体分享包流式写出', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'chatsupi-export-')) })
  afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

  it('流式写出含多张图片与录音的实体文件，结果可被原 schema 无损解析', async () => {
    const file: EntityFile = entityFileSchema.parse({
      format: 'chatsupi.entity',
      version: 1,
      content: {
        name: '流式导出测试角色',
        modules: [],
        imageLibrary: [
          { id: imageA, name: '图 A' },
          { id: imageB, name: '图 B' },
        ],
        voiceLibrary: [
          { id: '44444444-4444-4444-8444-444444444444', name: '测试音色', note: '', transcript: '你好', reference: { id: voiceA, name: 'ref.wav' } },
        ],
        recordings: { [voiceA]: Buffer.from('wav-bytes').toString('base64') },
        images: {
          [imageA]: Buffer.from('png-a').toString('base64'),
          [imageB]: Buffer.from('png-b').toString('base64'),
        },
      },
    })
    const destination = join(dir, 'entity.json')
    await writeNativeJsonFile(destination, file)
    await expectExportClosed()
    const raw = await readFile(destination, 'utf8')
    expect(entityFileSchema.parse(JSON.parse(raw))).toEqual(file)
    expect(await readdir(dir)).toEqual(['entity.json'])
  })

  it('超过大小上限时立即中止并清理临时文件', async () => {
    const file: EntityFile = entityFileSchema.parse({
      format: 'chatsupi.entity',
      version: 1,
      content: {
        name: '超大角色',
        modules: [],
        imageLibrary: [{ id: imageA, name: '大图' }],
        images: { [imageA]: 'A'.repeat(2048) },
      },
    })
    const destination = join(dir, 'too-big.json')
    await expect(writeNativeJsonFile(destination, file, { limitBytes: 512 })).rejects.toThrow('128 MiB')
    await expectExportClosed()
    expect(await readdir(dir)).toEqual([])
  })

  it('清理导出文件名中的非法字符', () => {
    expect(sanitizeExportName('林:角色/测试?*')).toBe('林角色测试')
    expect(sanitizeExportName('   ')).toBe('未命名')
  })
})
