import type { z } from 'zod'
import { zhCN } from 'zod/locales'
import { ToolError } from '@chatsupi/core/modules'

/** 仅转换工具自身的入参校验错误，不向模型透传执行异常。 */
export function parseToolArguments<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw, { error: zhCN().localeError })
  if (result.success) return result.data
  throw new ToolError(result.error.issues.slice(0, 4).map(({ path, code, message }) =>
    `${path.join('.') || '参数'}：${code === 'unrecognized_keys' ? '包含未声明的字段' : message}`,
  ).join('，'), { code: 'invalid_arguments' })
}
