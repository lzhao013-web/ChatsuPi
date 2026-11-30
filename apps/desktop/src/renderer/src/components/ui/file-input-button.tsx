import { useRef } from 'react'
import { Upload } from 'lucide-react'
import { Button } from './button'

export function FileInputButton({ label, buttonLabel = label, accept, disabled, onFile }: {
  label: string; buttonLabel?: string; accept: string; disabled?: boolean; onFile: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <input ref={input} hidden type="file" aria-label={label} accept={accept} disabled={disabled} onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) onFile(file)
    }} />
    <Button type="button" variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
      <Upload size={14} aria-hidden="true" />{buttonLabel}
    </Button>
  </>
}
