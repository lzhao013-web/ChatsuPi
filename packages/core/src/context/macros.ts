import { builtinRandomSource, maxRandomDraws, maxRandomWeight, randomWeightTotalIssue, type RandomSource } from '../contracts/random-sources'
import { WeightedPool } from './random-draw'

type Name = 'char' | 'user'
type Node = string | { name: string; args: Node[][]; custom?: true }
const maxDepth = 32
const maxOperations = 10_000
const maxCharacters = 4 * 1024 * 1024
const arities: Record<string, [number, number]> = {
  char: [0, 0], user: [0, 0], roll: [1, 1], random: [1, 10_000], 'random.weighted': [2, 20_000], 'random.from': [1, 3],
  'now.date': [0, 0], 'now.time': [0, 0], 'now.datetime': [0, 0],
  setvar: [2, 2], getvar: [1, 1], addvar: [2, 2], incvar: [1, 1], decvar: [1, 1], unsetvar: [1, 1],
}

/** 先解析后执行，注释和转义中的内容不会产生任何宏副作用。 */
function parse(source: string, allowCustom = false, onSource?: (name: string | null, start: number, end: number) => void): Node[] {
  if (source.length > maxCharacters) throw new Error('宏模板超过 4194304 字符 限制')
  let at = 0, count = 0
  const literalMacro = (): string => {
    const start = at
    let depth = 0
    while (at < source.length) {
      if (source.startsWith('{{', at)) { if (++depth > maxDepth) throw new Error('宏嵌套超过 32 层'); at += 2 }
      else if (source.startsWith('}}', at)) { at += 2; if (--depth === 0) return source.slice(start, at) }
      else at++
    }
    throw new Error('宏缺少闭合标记 }}')
  }
  const sequence = (depth: number, argument: boolean): Node[] => {
    if (depth > maxDepth) throw new Error('宏嵌套超过 32 层')
    const nodes: Node[] = []
    let text = ''
    const flush = () => { if (text) { nodes.push(text); text = '' } }
    while (at < source.length) {
      if (argument && (source.startsWith('::', at) || source.startsWith('}}', at))) break
      if (source.startsWith('\\{{', at)) { at++; text += literalMacro(); continue }
      if (!source.startsWith('{{', at)) { text += source[at++]; continue }
      flush()
      if (++count > maxOperations) throw new Error('宏数量超过 10000 个')
      if (source.startsWith('{{//', at)) { literalMacro(); continue }
      at += 2
      const start = at
      while (at < source.length && !source.startsWith('::', at) && !source.startsWith('}}', at) && !source.startsWith('{{', at)) at++
      const head = source.slice(start, at).trim()
      const roll = /^roll\s+([\s\S]+)$/u.exec(head)
      const name = roll ? 'roll' : head
      const args: Node[][] = roll ? [[roll[1]]] : []
      while (source.startsWith('::', at)) {
        at += 2
        const from = at
        const arg = sequence(depth + 1, true)
        if (onSource && name === 'random.from' && !args.length) {
          onSource(arg.every(part => typeof part === 'string') ? arg.join('').trim() : null, from, at)
        }
        args.push(arg)
      }
      if (!source.startsWith('}}', at)) throw new Error('宏缺少闭合标记 }} 或宏名称无效')
      at += 2
      const arity = Object.hasOwn(arities, name) ? arities[name] : undefined
      if (!arity && allowCustom && !args.length && isCustomMacroName(name)) { nodes.push({ name, args, custom: true }); continue }
      if (!arity) throw new Error(`未知模板变量 {{${name}}} 或不支持的宏`)
      if (name === 'random.weighted' && args.length % 2) throw new Error('random.weighted 须按「权重::选项」成对填写')
      if (args.length < arity[0] || args.length > arity[1]) throw new Error(`宏 ${name} 参数数量不正确`)
      nodes.push({ name, args })
    }
    flush()
    return nodes
  }
  return sequence(0, false)
}

export function randomSourceReferences(text: string) {
  const refs: { name: string | null; start: number; end: number }[] = []
  if (text.includes('random.from')) parse(text, true, (name, start, end) => refs.push({ name, start, end }))
  return refs
}

export function isCustomMacroName(name: string): boolean {
  return name.length <= 120 && /^[\p{L}_][\p{L}\p{M}\p{N}_-]*$/u.test(name) && !Object.hasOwn(arities, name) && !['__proto__', 'constructor', 'prototype'].includes(name)
}

export function macroReferences(source: string, custom?: Set<string>): Set<Name> {
  const names = new Set<Name>()
  const visit = (nodes: Node[]) => {
    for (const node of nodes) if (typeof node !== 'string') {
      if (node.custom) custom?.add(node.name)
      if (node.name === 'char' || node.name === 'user') names.add(node.name)
      node.args.forEach(visit)
    }
  }
  visit(parse(source, custom !== undefined))
  return names
}

/** Web Crypto 同时用于 Electron 主进程与无副作用的编辑预览，不依赖 Node 模块。 */
function randomBelow(limit: number): number {
  const ceiling = Math.floor(0x100000000 / limit) * limit
  const bytes = new Uint32Array(1)
  do { crypto.getRandomValues(bytes) } while (bytes[0] >= ceiling)
  return bytes[0] % limit
}

export class MacroRuntime {
  private values: Map<string, string>
  private operations = 0
  private characters = 0
  private readonly date: string
  private readonly time: string
  private readonly pools = new Map<string, WeightedPool>()

  static withSources(sources?: readonly RandomSource[], variables?: Record<string, string>, now?: Date) {
    return new MacroRuntime(variables, undefined, now, sources)
  }

  constructor(variables: Record<string, string> = {}, private readonly random: (limit: number) => number = randomBelow,
    now = new Date(), private readonly sources: readonly RandomSource[] = []) {
    this.values = new Map(Object.entries(variables))
    const two = (value: number) => String(value).padStart(2, '0')
    this.date = `${String(now.getFullYear()).padStart(4, '0')}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
    this.time = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`
  }
  snapshot(): Record<string, string> { return Object.fromEntries(this.values) }

  render(source: string, resolve: (name: Name) => string, custom?: Record<string, string>): string {
    const nodes = parse(source, custom !== undefined)
    const before = new Map(this.values)
    const bounded = (text: string) => {
      if (text.length > maxCharacters || (this.characters += text.length) > maxCharacters) throw new Error('宏展开超过 4194304 字符 限制')
      return text
    }
    const key = (value: string) => {
      const name = value.trim()
      if (!name || name.length > 120) throw new Error('宏变量名须为 1 到 120 个字符')
      return name
    }
    const numeric = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined
    const numberText = (value: number) => {
      if (!Number.isFinite(value)) throw new Error('宏数值运算超出有限数值范围')
      return String(value)
    }
    const evaluate = (parts: Node[]): string => {
      const result: string[] = []
      let size = 0
      for (const node of parts) {
        let text: string
        if (typeof node === 'string') text = node
        else {
          if (++this.operations > maxOperations) throw new Error('宏执行超过 10000 次限制')
          const argument = (index: number) => evaluate(node.args[index])
          switch (node.name) {
            case 'char': case 'user': text = resolve(node.name); break
            case 'now.date': text = this.date; break
            case 'now.time': text = this.time; break
            case 'now.datetime': text = `${this.date} ${this.time}`; break
            // 只求值被选中的分支，其他分支内的赋值与随机宏不执行。
            case 'random': text = argument(this.random(node.args.length)); break
            case 'random.weighted': {
              const ends: number[] = []
              let total = 0
              for (let i = 0; i < node.args.length; i += 2) {
                const raw = argument(i).trim()
                const weight = Number(raw)
                if (!/^\d+$/u.test(raw) || weight > maxRandomWeight) throw new Error(`random.weighted 第 ${i / 2 + 1} 项的权重须为 0 至 ${maxRandomWeight} 的整数`)
                total += weight
                ends.push(total)
              }
              const issue = randomWeightTotalIssue(total)
              if (issue) throw new Error(`random.weighted：${issue}`)
              const ticket = this.random(total)
              const selected = ends.findIndex(end => ticket < end)
              text = argument(selected * 2 + 1)
              break
            }
            case 'random.from': {
              const name = argument(0).trim()
              const amount = node.args.length > 1 ? argument(1).trim() : '1'
              const mode = node.args.length > 2 ? argument(2).trim() : 'unique'
              if (!/^[1-9]\d*$/u.test(amount) || Number(amount) > maxRandomDraws) throw new Error(`random.from 抽取数量须为 1 至 ${maxRandomDraws} 的整数`)
              if (mode !== 'unique' && mode !== 'repeat') throw new Error('random.from 抽取方式须为 unique 或 repeat')
              const count = Number(amount)
              if ((this.operations += count) > maxOperations) throw new Error('宏执行超过 10000 次限制')
              let pool = this.pools.get(name)
              if (!pool) {
                const source = name === builtinRandomSource.name ? builtinRandomSource : this.sources.find(item => item.name === name)
                if (!source) throw new Error(`找不到随机源「${name}」，请检查名称或在全局设置的「随机源库」中添加。`)
                pool = new WeightedPool(source)
                this.pools.set(name, pool)
              }
              text = pool.draw(count, mode === 'repeat', this.random)
              break
            }
            case 'roll': {
              const expression = argument(0).trim()
              const dice = /^(?:(\d*)d)?([1-9]\d*)$/iu.exec(expression)
              if (!dice) throw new Error(`骰子表达式无效：${expression}`)
              const count = dice[1] ? Number(dice[1]) : 1, sides = Number(dice[2])
              if (count < 1 || count > 1000 || sides > 1_000_000_000) throw new Error('骰子限制：最多 1000 颗，每颗最多 1000000000 面')
              if ((this.operations += count) > maxOperations) throw new Error('宏执行超过 10000 次限制')
              let total = 0
              for (let i = 0; i < count; i++) total += this.random(sides) + 1
              text = String(total); break
            }
            default: {
              if (node.custom) {
                const value = custom && Object.hasOwn(custom, node.name) ? custom[node.name] : undefined
                if (!value?.trim()) throw new Error(`自定义宏 {{${node.name}}} 尚未填写，请在会话右上角「更多 → 自定义宏」中设置。`)
                text = value; break
              }
              const name = key(argument(0))
              const previous = this.values.get(name)
              if (node.name === 'getvar') text = previous ?? ''
              else if (node.name === 'unsetvar') { this.values.delete(name); text = '' }
              else if (node.name === 'setvar') { this.values.set(name, bounded(argument(1))); text = '' }
              else if (node.name === 'addvar') {
                const value = argument(1), left = previous === undefined ? 0 : numeric(previous), right = numeric(value)
                this.values.set(name, bounded(left !== undefined && right !== undefined ? numberText(left + right) : (previous ?? '') + value))
                text = ''
              } else {
                const value = previous === undefined ? 0 : numeric(previous)
                if (value === undefined) throw new Error(`宏 ${node.name} 要求变量 ${name} 为数值`)
                text = numberText(value + (node.name === 'incvar' ? 1 : -1)); this.values.set(name, text)
              }
              if (this.values.size > 1000) throw new Error('会话宏变量超过 1000 个限制')
              if ([...this.values].reduce((size, [name, value]) => size + name.length + value.length, 0) > maxCharacters) throw new Error('会话宏变量总长度超过 4194304 字符 限制')
            }
          }
        }
        size += text.length
        if (size > maxCharacters) throw new Error('宏展开超过 4194304 字符 限制')
        result.push(text)
      }
      return result.join('')
    }
    try { return bounded(evaluate(nodes)) }
    catch (error) { this.values = before; throw error }
  }
}
