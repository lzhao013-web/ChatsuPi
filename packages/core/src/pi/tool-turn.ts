const field = 'end_turn'

/** 只扩展发给模型的参数表。业务工具与授权逻辑仍使用原来的参数。 */
export function turnParameters(schema: object): object {
  const properties = 'properties' in schema ? schema.properties as Record<string, unknown> : {}
  if (Object.hasOwn(properties, field)) throw new Error(`工具参数名 ${field} 已保留给回合控制`)
  return { ...schema, properties: { ...properties, [field]: { type: 'boolean', description: '只在已经交付所需正文、且正文不依赖本批工具结果时，在最后一个调用设为 true。整批成功才结束。要报告操作完成、拒绝或失败，必须先收到真实结果，本批省略此参数或设为 false。工具结果和思考不算正文。' } } }
}

export function businessArguments(args: unknown): unknown {
  if (!args || typeof args !== 'object' || !Object.hasOwn(args, field)) return args
  const copy = { ...args } as Record<string, unknown>
  delete copy[field]
  return copy
}

export function requestsTurnEnd(args: Record<string, unknown>): boolean { return args[field] === true }
