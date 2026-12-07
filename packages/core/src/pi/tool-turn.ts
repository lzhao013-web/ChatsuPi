const field = 'end_turn'

/** 只扩展发给模型的参数表。业务工具与授权逻辑仍使用原来的参数。 */
export function turnParameters(schema: object): object {
  const properties = 'properties' in schema ? schema.properties as Record<string, unknown> : {}
  if (Object.hasOwn(properties, field)) throw new Error(`工具参数名 ${field} 已保留给回合控制`)
  return { ...schema, properties: { ...properties, [field]: { type: 'boolean', description: '如果不再需要查看工具结果或继续回答，在本批最后一个调用中设为 true。整批成功且满足本次输出要求时结束。普通聊天必须先写正文，工具结果和思考不算正文。需要看结果时省略或设为 false。' } } }
}

export function businessArguments(args: unknown): unknown {
  if (!args || typeof args !== 'object' || !Object.hasOwn(args, field)) return args
  const copy = { ...args } as Record<string, unknown>
  delete copy[field]
  return copy
}

export function requestsTurnEnd(args: Record<string, unknown>): boolean { return args[field] === true }
