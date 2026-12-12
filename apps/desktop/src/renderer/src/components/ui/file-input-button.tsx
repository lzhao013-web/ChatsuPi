import { useRef } from 'react'
import { Upload } from 'lucide-react'
import { Button } from './button'

export function FileInputButton({ label, buttonLabel = label, accept, disabled, onFile, onFiles }: {
  label: string; buttonLabel?: string; accept: string; disabled?: boolean; onFile: (file: File) => void; onFiles?: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <input ref={input} hidden type="file" multiple={!!onFiles} aria-label={label} accept={accept} disabled={disabled} onChange={(event) => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length > 1 && onFiles) onFiles(files)
      else if (files[0]) onFile(files[0])
    }} />
    <Button type="button" variant="secondary" disabled={disabled} onClick={() => input.current?.click()}>
      <Upload size={14} aria-hidden="true" />{buttonLabel}
    </Button>
  </>
}
