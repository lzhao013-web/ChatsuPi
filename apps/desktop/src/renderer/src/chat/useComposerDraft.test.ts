import { describe, expect, it } from 'vitest'
import { loadStoredDrafts, retainSessionDrafts, saveStoredDrafts } from './useComposerDraft'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
    size: () => data.size,
  }
}

describe('输入框草稿持久化', () => {
  it('保存并恢复非空草稿，忽略空白条目并在清空时删除存储项', () => {
    const storage = memoryStorage()
    saveStoredDrafts({
      s1: { text: '未发送的草稿', images: ['img-1'], references: [{ kind: 'entity', id: 'e1', label: '助手' }] },
      s2: { text: '', images: [], references: [] },
    }, storage)
    expect(loadStoredDrafts(storage)).toEqual({
      s1: { text: '未发送的草稿', images: ['img-1'], references: [{ kind: 'entity', id: 'e1', label: '助手' }] },
    })
    saveStoredDrafts({ s1: { text: '', images: [], references: [] } }, storage)
    expect(storage.size()).toBe(0)
    expect(loadStoredDrafts(storage)).toEqual({})
  })

  it('按完整会话目录清理已删除会话的草稿，不丢弃其他会话的附件', () => {
    const storage = memoryStorage()
    const draft = { text: '稍后再发', references: [], images: ['图片'] }
    saveStoredDrafts(retainSessionDrafts({ a: draft, b: draft }, [{ id: 'b' }]), storage)
    expect(loadStoredDrafts(storage)).toEqual({ b: draft })
    saveStoredDrafts(retainSessionDrafts(loadStoredDrafts(storage), []), storage)
    expect(storage.size()).toBe(0)
  })

  it('遇到损坏数据或非法引用时安全忽略', () => {
    const storage = memoryStorage()
    storage.setItem('chatsupi:composer-drafts:v1', '{invalid json')
    expect(loadStoredDrafts(storage)).toEqual({})
    storage.setItem('chatsupi:composer-drafts:v1', JSON.stringify({
      s1: { text: '保留正文', images: ['ok', 123], references: [{ kind: 'bad', id: '1', label: 'x' }, { kind: 'session', id: 's2', label: '会话' }] },
      s2: 'not-an-object',
    }))
    expect(loadStoredDrafts(storage)).toEqual({
      s1: { text: '保留正文', images: ['ok'], references: [{ kind: 'session', id: 's2', label: '会话' }] },
    })
  })
})
