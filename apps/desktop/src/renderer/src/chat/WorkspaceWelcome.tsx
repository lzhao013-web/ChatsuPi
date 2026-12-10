import { FolderOpen, Plus, Settings2, TriangleAlert } from 'lucide-react'
import type { Entity, UnavailableEntity } from '@chatsupi/core/chat-contracts'
import { Button } from '../components/ui/button'
import { EntityAvatar } from './Appearance'

export function WorkspaceWelcome({ selected, hasEntities, error, busy, report, start, edit, create, guide }: {
  selected: Entity | UnavailableEntity | null; hasEntities: boolean; error: string; busy: boolean
  report: (message: string) => void; start: (entity: Entity) => void; edit: (entity: Entity) => void; create: () => void; guide: () => void
}) {
  return <div className="chat-panel">
    {error && <div className="chat-notices"><p role="alert" className="error-box">{error}</p></div>}
    {selected && 'issue' in selected ? <section className="welcome" aria-label="实体配置异常">
      <TriangleAlert size={32} className="text-warning" aria-hidden="true" />
      <h2 className="max-w-full wrap-anywhere">无法打开「{selected.name}」</h2>
      <div className="max-w-full space-y-2 wrap-anywhere"><p>{selected.issue}</p><code className="select-text">entities/{selected.id}.json</code></div>
      <p>已有会话仍保留。请关闭应用，修复或从备份恢复此文件后重新打开。</p>
      <Button type="button" variant="secondary" onClick={() => void window.chatsupiChat.openStorageDirectory('config').catch((cause: unknown) => report(cause instanceof Error ? cause.message : '无法打开配置目录'))}><FolderOpen size={16} aria-hidden="true" />打开配置目录</Button>
    </section> : selected ? <div className="welcome">
      <EntityAvatar entity={selected} className="welcome-avatar" /><h2>{selected.name}</h2>
      <p>这个实体还没有会话。<br />开启一段新对话，或先调整它的模块与外观配置。</p>
      <div className="welcome-actions">
        <Button type="button" disabled={busy} onClick={() => start(selected)}><Plus size={16} aria-hidden="true" />开始新会话</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => edit(selected)}><Settings2 size={15} aria-hidden="true" />实体设置</Button>
      </div>
    </div> : <div className="welcome">
      <img className="welcome-icon" src="./app-icon.png" alt="" width={88} height={88} />
      {hasEntities ? <><h2>选择实体，继续对话</h2><p>从左侧选择一个已有实体开始会话，或创建新的对话实体。</p>
        <div className="welcome-actions"><Button type="button" onClick={create}><Plus size={16} aria-hidden="true" />创建新实体</Button></div></>
        : <><h2>你的对话，由你决定</h2><p>把指令、角色、人设和资料组合成自己的对话实体。<br />直接编辑消息与上下文，保留每一次真实请求。</p>
          <Button type="button" onClick={create}><Plus size={16} aria-hidden="true" />创建第一个实体</Button></>}
      <Button type="button" variant="secondary" disabled={busy} onClick={guide}>问问 ChatsuPi 向导</Button>
    </div>}
  </div>
}
