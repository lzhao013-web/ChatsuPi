import { sceneDraftEarlierLimit, sceneDraftMaterialLimit, type SceneDraft, type SceneDraftSources } from '@chatsupi/core/illustration'

interface SceneDraftContextProps {
  draft: SceneDraft
  sources: SceneDraftSources
  earlierIds: string[]
  chooseEarlier(ids: string[]): void
  changeMaterial(text: string): void
  destination: string
  systemPrompt: string
}

const roleLabel = { user: '用户', assistant: '助手' }

export function SceneDraftContext({ draft, sources, earlierIds, chooseEarlier, changeMaterial, destination, systemPrompt }: SceneDraftContextProps) {
  const earlier = sources.earlier.filter(({ id }) => earlierIds.includes(id))
  return <details className="settings-disclosure">
    <summary>查看与补选拟写上下文</summary>
    <div className="grid gap-3 mt-2">
      <p className="hint">拟写时发送给：{destination}</p>
      <details className="settings-disclosure">
        <summary>查看拟写提示词</summary>
        <pre className="tool-data-surface max-h-48 overflow-auto" aria-label="将发送的拟写提示词">{systemPrompt}</pre>
      </details>
      {sources.earlier.length > 0 && <>
        <label>补选更早的对话<select value="" onChange={e => chooseEarlier([...earlierIds, e.target.value])} disabled={earlierIds.length >= sceneDraftEarlierLimit}>
          <option value="" disabled>{earlierIds.length >= sceneDraftEarlierLimit ? `已选满 ${sceneDraftEarlierLimit} 条` : '选择一条对话加入拟写'}</option>
          {[...sources.earlier].reverse().filter(({ id }) => !earlierIds.includes(id)).map(({ id, number, role, content }) =>
            <option key={id} value={id}>第 {number} 条 · {roleLabel[role]}：{content.replace(/\s+/gu, ' ').slice(0, 64)}</option>)}
        </select></label>
        {earlier.length > 0 && <ul className="grid gap-1" aria-label="已补选的对话">{earlier.map(({ id, number }) =>
          <li key={id}>第 {number} 条对话 <button type="button" className="text-button" aria-label={`移除第 ${number} 条对话`} onClick={() => chooseEarlier(earlierIds.filter(value => value !== id))}>移除</button></li>)}</ul>}
      </>}
      <label>补充素材（仅用于拟写）<textarea value={draft.material} onChange={e => changeMaterial(e.target.value)} maxLength={sceneDraftMaterialLimit} placeholder="例如：角色的外观、较早的场景设定" /></label>
      <dl className="grid gap-2 max-h-64 overflow-y-auto" aria-label="将发送的拟写内容">
        <dt className="font-semibold">目标消息</dt>
        <dd>{draft.target ? <pre className="tool-data-surface">{draft.target.content}</pre> : '目标消息未参与有效对话，不发送。'}</dd>
        {draft.context.length > 0 && <><dt className="font-semibold">较早的对话（{draft.context.length} 条）</dt>
          <dd className="grid gap-2">{draft.context.map(({ role, content }, index) => <div key={index}>
            <p className="hint">{roleLabel[role]}</p><pre className="tool-data-surface">{content}</pre>
          </div>)}</dd></>}
        {draft.references.length > 0 && <>
          <dt className="font-semibold">参考图{draft.sendReferenceImages ? '（同时发送图片）' : '（只发送编号和名称）'}</dt>
          <dd><ol>{draft.references.map(({ name }, index) => <li key={index}>图 {index + 1}：{name}</li>)}</ol></dd>
        </>}
        {draft.material && <><dt className="font-semibold">补充素材</dt><dd><pre className="tool-data-surface">{draft.material}</pre></dd></>}
        {draft.hint && <><dt className="font-semibold">本次补充</dt><dd><pre className="tool-data-surface">{draft.hint}</pre></dd></>}
      </dl>
    </div>
  </details>
}
