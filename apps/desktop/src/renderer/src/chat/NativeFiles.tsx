import { useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { nativeFileSchema, type NativeFile } from '@chatsupi/core/exchange'
import { Button } from '../components/ui/button'

export function ImportNative<F extends NativeFile['format']>({ format, label, adopt }: {
  format: F; label: string; adopt: (file: Extract<NativeFile, { format: F }>) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const read = async (file: File) => {
    setError('')
    try {
      const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
      const parsed = nativeFileSchema.safeParse(raw)
      if (!parsed.success || parsed.data.format !== format) throw new Error()
      adopt(parsed.data as Extract<NativeFile, { format: F }>)
    } catch { setError(`无法${label}：请选择 ChatsuPi 导出的对应 JSON 文件（版本 1）。`) }
  }
  return <>
    <input type="file" hidden ref={input} accept=".json,application/json" aria-label={`${label} JSON 文件`} onChange={(event) => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void read(file)
    }} />
    <Button type="button" variant="secondary" onClick={() => input.current?.click()}><Upload size={15} aria-hidden="true" />{label}</Button>
    {error && <p role="alert" className="error-box">{error}</p>}
  </>
}

export function ExportCharacter({ config }: { config: Extract<NativeFile, { format: 'chatsupi.character' }>['content'] }) {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const download = async () => {
    setError(''); setBusy(true)
    try { await window.chatsupiChat.exportNative({ format: 'chatsupi.character', version: 1, content: config }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '导出角色设定失败') }
    finally { setBusy(false) }
  }
  return <><Button type="button" variant="secondary" disabled={busy} onClick={() => void download()}><Download size={14} aria-hidden="true" />导出角色设定</Button>
    {error && <p role="alert" className="error-box">{error}</p>}</>
}
