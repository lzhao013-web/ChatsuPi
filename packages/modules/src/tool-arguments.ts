import { z } from 'zod'
import { zhCN } from 'zod/locales'
import { ToolError } from '@chatsupi/core/modules'

const { localeError } = zhCN()
const types: Record<string, string> = {
  number: '数字', int: '整数', string: '字符串', boolean: '布尔值', object: '对象', array: '数组',
}

function typeMismatch(expected: string[], input: unknown) {
  const want = expected.map(type => types[type] ?? type).join('或')
  if (input === undefined) return `缺少必填参数，期望${want}`
  const actual = z.core.util.getParsedType(input)
  // 只回显简短的标量，不把整份草稿、长文本或对象发回模型。
  const show = typeof input === 'number' || typeof input === 'boolean' || (typeof input === 'string' && /^[\p{L}\p{N}_.+-]{0,24}$/u.test(input))
  return `期望${want}，实际收到${types[actual] ?? actual}${show ? ` ${JSON.stringify(input)}` : ''}`
}

type Issue = z.core.$ZodIssue

// 先看哪种结构能识别传入的字段，避免把另一分支缺少的必填项当成修改建议。
function mismatches(branch: Issue[]) {
  let count = 0
  for (const issue of branch) {
    if (issue.code === 'unrecognized_keys') count += issue.keys.length
    else if (issue.input === undefined || issue.code === 'invalid_value') count++
  }
  return count
}

function* messages(issues: Issue[], parent: PropertyKey[] = []): Generator<string> {
  for (const issue of issues) {
    const path = [...parent, ...issue.path]
    let message = issue.code === 'unrecognized_keys' ? '包含未声明的字段' : issue.message
    if (issue.code === 'invalid_union' && issue.errors.length) {
      const expected = issue.errors.flatMap(branch => {
        const [first] = branch
        return branch.length === 1 && first.code === 'invalid_type' && !first.path.length ? [first.expected] : []
      })
      if (expected.length === issue.errors.length) {
        message = typeMismatch([...new Set(expected)], issue.input)
      } else {
        const [closest] = issue.errors.toSorted((a, b) => mismatches(a) - mismatches(b) || a.length - b.length)
        yield* messages(closest, path)
        continue
      }
    } else if (issue.code === 'invalid_union' && 'options' in issue && issue.options?.length) {
      message = `期望以下值之一：${issue.options.join('、')}`
    }
    yield `${z.core.toDotPath(path) || '参数'}：${message}`
  }
}

/** 仅转换工具自身的入参校验错误，不向模型透传执行异常。 */
export function parseToolArguments<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw, { reportInput: true, error: issue =>
    issue.code === 'invalid_type' ? typeMismatch([issue.expected], issue.input) : localeError(issue) })
  if (result.success) return result.data
  const errors: string[] = []
  for (const message of messages(result.error.issues)) {
    errors.push(message)
    if (errors.length === 4) break
  }
  throw new ToolError(errors.join('，'), { code: 'invalid_arguments' })
}
