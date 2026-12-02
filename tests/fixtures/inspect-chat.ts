import type { Page } from '@playwright/test'

/** 同时检查可编辑会话和最近一页只读记录的跨层测试。 */
export function inspectChat(page: Page, id: string | null) {
  return page.evaluate(async (sessionId) => {
    const state = await window.chatsupiChat.load(sessionId)
    const runs = sessionId ? (await window.chatsupiChat.history({ sessionId, before: null })).runs : []
    return { ...state, runs }
  }, id)
}
