import type { Page } from '@playwright/test'

/** 只展开所属分组，不进入主页或切换到其他会话。 */
export async function openSession(page: Page, title: string) {
  const navigation = page.getByRole('navigation', { name: '实体和会话', exact: true })
  const group = navigation.locator('.entity-group').filter({ has: page.getByRole('button', { name: title, exact: true, includeHidden: true }) })
  if (!await navigation.isVisible()) await page.getByRole('button', { name: '打开导航', exact: true }).click()
  const disclosure = group.locator('button[aria-controls^="entity-sessions-"]')
  if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click()
  await group.getByRole('button', { name: title, exact: true }).click()
}
