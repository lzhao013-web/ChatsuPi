import type { Page } from '@playwright/test'

/** 先选择所属实体展开会话，再选择目标会话。窄窗口在每一步按当前状态打开导航。 */
export async function openSession(page: Page, title: string) {
  const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
  const group = navigation.locator('.entity-group').filter({ has: page.getByRole('button', { name: title, exact: true, includeHidden: true }) })
  for (const target of [group.locator('.entity-button'), group.getByRole('button', { name: title, exact: true })]) {
    if (!await navigation.isVisible()) await page.getByRole('button', { name: '打开导航', exact: true }).click()
    await target.click()
  }
}
