import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RegexResult, RuntimeRegexRule } from '@chatsupi/core/regex-contracts'
import { Button } from '../components/ui/button'
import { ActivityFold } from './ActivityToggle'
import { MarkdownContent } from './MarkdownContent'
import './regex.css'

export function RegexReply({ text, rules, depth, streaming = false, issue, className, copy, after }: {
  text: string; rules: RuntimeRegexRule[]; depth: number; streaming?: boolean; issue?: string | null; className?: string; copy?: (text: string) => void
  after?: (original?: ReactNode) => ReactNode
}) {
  const empty = !text && !!after
  const applicable = useMemo(() => empty ? [] : rules.filter((rule) => rule.enabled && rule.target !== 'context'
    && (rule.minDepth === null || depth >= rule.minDepth) && (rule.maxDepth === null || depth <= rule.maxDepth)), [rules, depth, empty])
  const rulesKey = useMemo(() => JSON.stringify(applicable), [applicable])
  const key = `${rulesKey}\n${depth}\n${text}`
  const [result, setResult] = useState<{ key: string; value: RegexResult } | null>(null)
  const pending = useRef<{ key: string; text: string; rules: RuntimeRegexRule[]; depth: number } | null>(null)
  const running = useRef(false), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; pending.current = null } }, [])
  useEffect(() => {
    if (!applicable.length || issue) { pending.current = null; return }
    pending.current = { key, text, rules: applicable, depth }
    // 每个显示位置只保留一个执行中任务和最新累计正文，不堆积逐碎片替换。
    const pump = async () => {
      if (running.current) return
      running.current = true
      try {
        while (mounted.current && pending.current) {
          const job = pending.current; pending.current = null
          let value: RegexResult
          try { [value] = await window.chatsupiChat.processRegex({ rules: job.rules, scope: 'display', items: [{ id: 'reply', text: job.text, depth: job.depth }] }) }
          catch (cause) { value = { id: 'reply', text: job.text, steps: [], error: cause instanceof Error ? cause.message : '正则处理失败' } }
          if (mounted.current) setResult({ key: job.key, value })
        }
      } finally { running.current = false }
    }
    void pump()
  }, [key, issue])
  if (empty || (!applicable.length && !issue)) return <>{!empty && <MarkdownContent text={text} streaming={streaming} className={className} allowFontColor />}{after?.()}</>
  const current = result?.key === key || streaming ? result?.value : undefined
  const error = issue ?? current?.error
  const shown = issue ? text : current?.text
  const original = <ActivityFold variant={after ? 'step' : 'activity'} summary={<span>正则处理 · 查看原文</span>}>
    <pre className="regex-original tool-data-surface">{text}</pre>
    {shown !== undefined && copy && <div className="regex-original-actions"><Button type="button" variant="secondary" size="sm" onClick={() => copy(shown)}>复制处理后文本</Button></div>}
  </ActivityFold>
  return <>
    <div className="regex-reply" data-testid="regex-reply">
      {error && <p role="alert" className="warning-box">正则未生效，当前显示原文：{error}</p>}
      {shown === undefined ? <p className="hint" role="status">正则处理中…</p>
        : shown ? <MarkdownContent text={shown} streaming={streaming} className={className} allowFontColor /> : <p className="hint">正则处理后为空，原文仍保留。</p>}
      {!after && original}
    </div>
    {after?.(original)}
  </>
}
