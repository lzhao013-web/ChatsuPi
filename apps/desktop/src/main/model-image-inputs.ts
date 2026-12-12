import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { AvailableModel } from '@chatsupi/core/model'

const entries = z.array(z.tuple([z.string().min(1).max(200), z.boolean().nullable()])).max(10_000)

/** 只缓存服务明确声明的输入能力。即使接口地址相同，不同连接的账号也可能看到不同的模型。 */
export class ModelImageInputs {
  private readonly catalogs = new Map<string, Map<string, boolean | null>>()

  constructor(private readonly state: string) {}

  private file(connectionId: string) {
    return join(this.state, `model-image-inputs-${z.uuid().parse(connectionId)}.json`)
  }

  readonly get = (connectionId: string, modelId: string) => {
    let catalog = this.catalogs.get(connectionId)
    if (!catalog) {
      const file = this.file(connectionId)
      catalog = new Map()
      if (existsSync(file)) {
        try { catalog = new Map(entries.parse(JSON.parse(readFileSync(file, 'utf8')))) }
        catch { console.warn('无法读取模型图片输入缓存，请重新获取该连接的模型列表') }
      }
      this.catalogs.set(connectionId, catalog)
    }
    return catalog.get(modelId)
  }

  replace(connectionId: string, models: AvailableModel[]) {
    const next = new Map<string, boolean | null>()
    for (const { id, imageInput } of models) if (imageInput !== undefined) next.set(id, imageInput)
    const file = this.file(connectionId)
    if (next.size || existsSync(file)) {
      const temporary = `${file}.pending`
      writeFileSync(temporary, JSON.stringify([...next]), { mode: 0o600 })
      renameSync(temporary, file)
    }
    this.catalogs.set(connectionId, next)
  }
}
