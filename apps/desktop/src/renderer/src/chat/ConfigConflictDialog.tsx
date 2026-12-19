import { useState } from 'react'
import type { ConfigConflictResolution, ConfigPublicationConflict } from '@chatsupi/core/config-files'
import { Button } from '../components/ui/button'
import { Dialog } from '../components/ui/dialog'

export function ConfigConflictDialog({
  conflicts,
  onResolved,
  onClose,
}: {
  conflicts: ConfigPublicationConflict[]
  onResolved: (remaining: ConfigPublicationConflict[], notice?: string) => void
  onClose: () => void
}) {
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const resolve = async (conflict: ConfigPublicationConflict, resolution: ConfigConflictResolution) => {
    setBusyId(conflict.jobId)
    setError('')
    setNotice('')
    try {
      const result = await window.chatsupiChat.resolveConfigConflict(conflict.jobId, resolution)
      const remaining = await window.chatsupiChat.configConflicts()
      const message = resolution === 'keep-disk'
        ? `已保留磁盘上的「${conflict.path}」。`
        : result.backupPath
          ? `已应用挂起版本到「${conflict.path}」，原磁盘文件已备份至 ${result.backupPath}。`
          : `已应用挂起版本到「${conflict.path}」。`
      setNotice(message)
      onResolved(remaining, message)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '未能解决配置冲突。')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Dialog
      title="处理配置文件冲突"
      className="context-compact-dialog"
      onClose={busyId === null ? onClose : () => {}}
      footer={<div className="app-dialog-actions">
        <Button type="button" variant="secondary" disabled={busyId !== null} onClick={onClose}>关闭</Button>
      </div>}
    >
      <div className="grid gap-3">
        <p className="settings-description">
          应用上次未完成发布的配置文件在磁盘上已被外部修改。为避免覆盖手改内容，相关写入已暂停。请选择每一项的处理方式：
        </p>
        {error && <p role="alert" className="error-box">{error}</p>}
        {notice && <p role="status" className="settings-notice">{notice}</p>}
        {conflicts.map((conflict) => (
          <div key={conflict.jobId} className="grid gap-2 rounded-lg border border-[var(--border)] p-3">
            <div className="flex items-center justify-between gap-2">
              <strong className="truncate">{conflict.path}</strong>
              <span className="hint shrink-0">{conflict.kind === 'delete' ? '挂起删除' : '挂起更新'}</span>
            </div>
            <p className="hint">
              {conflict.diskValid
                ? conflict.diskExists
                  ? '磁盘上的文件格式有效，可以直接保留外部修改；若选择覆盖，磁盘当前文件会先备份为 .bak。'
                  : '磁盘上已无此文件，可直接放弃挂起操作，或用应用挂起版本重新写入。'
                : `${conflict.diskIssue ?? '磁盘文件格式无效。'}建议先备份覆盖，或手工修复磁盘文件后重试。`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busyId !== null || !conflict.diskValid}
                onClick={() => void resolve(conflict, 'keep-disk')}
              >
                保留磁盘修改
              </Button>
              <Button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(conflict, 'use-pending')}
              >
                用应用版本覆盖（保留备份）
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Dialog>
  )
}
