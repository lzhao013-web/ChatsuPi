import { Script } from 'node:vm'
import { regexRequestSchema, type RegexResult } from '../contracts/regex'

// 只执行固定程序，外部数据经 JSON 传入。限时覆盖正则编译、匹配与替换，不允许动态代码生成。
const runner = new Script(String.raw`
(() => {
  const request = JSON.parse(input);
  const maxOutput = 1048576;
  let traceSize = 0, outputSize = 0;
  const fail = (message) => { throw new Error(message); };
  function substitution(replacement, match, source) {
    const parts = []; let length = 0;
    const add = (text) => { length += text.length; if (length > maxOutput) fail('替换结果超过 1048576 字符'); parts.push(text); };
    for (let i = 0; i < replacement.length; i++) {
      const current = replacement[i], next = replacement[i + 1];
      if (current !== '$' || next === undefined) { add(current); continue; }
      if (next === '$') { add('$'); i++; }
      else if (next === '&') { add(match[0]); i++; }
      else if (next.charCodeAt(0) === 96) { add(source.slice(0, match.index)); i++; }
      else if (next === "'") { add(source.slice(match.index + match[0].length)); i++; }
      else if (next === '<' && match.groups !== undefined && replacement.indexOf('>', i + 2) >= 0) {
        const end = replacement.indexOf('>', i + 2);
        add(match.groups[replacement.slice(i + 2, end)] || ''); i = end;
      } else if (/\d/.test(next)) {
        const second = replacement[i + 2], two = second !== undefined && /\d/.test(second);
        const index = Number(next + (two ? second : ''));
        if (index > 0 && index < match.length) { add(match[index] || ''); i += two ? 2 : 1; }
        else if (Number(next) > 0 && Number(next) < match.length) { add(match[Number(next)] || ''); i++; }
        else add('$');
      } else add('$');
    }
    return parts.join('');
  }
  function replace(source, rule) {
    const regex = new RegExp(rule.pattern, rule.flags);
    const parts = []; let length = 0, previous = 0, matches = 0, match;
    const add = (text) => { length += text.length; if (length > maxOutput) fail('替换结果超过 1048576 字符'); parts.push(text); };
    while ((match = regex.exec(source)) !== null) {
      if (++matches > 100000) fail('单条规则匹配超过 100000 次');
      add(source.slice(previous, match.index)); add(substitution(rule.replacement, match, source));
      previous = match.index + match[0].length;
      if (!regex.global) break;
      if (match[0].length === 0) {
        const index = regex.lastIndex;
        const first = source.charCodeAt(index), second = source.charCodeAt(index + 1);
        regex.lastIndex += (regex.unicode || regex.unicodeSets) && first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff ? 2 : 1;
      }
    }
    add(source.slice(previous));
    return { text: parts.join(''), matches };
  }
  return JSON.stringify(request.items.map((item) => {
    let text = item.text; const steps = [];
    for (const rule of request.rules) {
      if (!rule.enabled || (rule.target !== 'both' && rule.target !== request.scope)
        || (rule.minDepth !== null && item.depth < rule.minDepth) || (rule.maxDepth !== null && item.depth > rule.maxDepth)) continue;
      try {
        const result = replace(text, rule);
        if (request.trace) {
          traceSize += text.length + result.text.length;
          if (traceSize > 4194304) fail('预览追踪超过 4194304 字符');
          steps.push({ name: rule.origin + ' / ' + rule.name, before: text, after: result.text, matches: result.matches });
        }
        text = result.text;
      } catch (error) {
        return { id: item.id, text: item.text, steps, error: '正则「' + rule.origin + ' / ' + rule.name + '」：' + error.message };
      }
    }
    outputSize += text.length;
    if (outputSize > 4194304) fail('正则输出总长度超过 4194304 字符');
    return { id: item.id, text, steps };
  }));
})()
`)

export function processRegex(input: unknown): RegexResult[] {
  const request = regexRequestSchema.parse(input)
  const failure = (error: string): RegexResult[] => request.items.map((item) => ({ id: item.id, text: item.text, steps: [], error }))
  if (request.items.reduce((size, item) => size + item.text.length, 0) > 4194304) return failure('正则输入总长度超过 4194304 字符')
  try {
    const output: string = runner.runInNewContext({ input: JSON.stringify(request) }, { timeout: 100, contextCodeGeneration: { strings: false, wasm: false } })
    return JSON.parse(output) as RegexResult[]
  } catch (error) {
    const timedOut = error !== null && typeof error === 'object' && 'code' in error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
    const detail = error !== null && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
    return failure(timedOut ? '正则处理超时（100 毫秒），未采用部分结果' : `正则处理失败：${detail}`)
  }
}
