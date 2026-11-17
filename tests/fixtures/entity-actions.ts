import { type Page } from '@playwright/test'

export async function openEntityMenu(page: Page, name?: string) {
  const group = page.locator('.entity-group').filter({ has: name
    ? page.getByRole('button', { name, exact: true })
    : page.locator('.entity-row.selected') })
  await group.locator('.entity-row').hover()
  await group.getByRole('button', { name: /^实体操作：/ }).click()
  return page.getByRole('menu')
}

export async function openEntitySettings(page: Page, name?: string) {
  const menu = await openEntityMenu(page, name)
  await menu.getByRole('menuitem', { name: '实体设置', exact: true }).click()
}
