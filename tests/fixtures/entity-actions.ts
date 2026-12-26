import { type ElectronApplication, type Page } from '@playwright/test'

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

export async function openEntityModules(page: Page, name?: string) {
  await openEntitySettings(page, name)
  const toggle = page.getByRole('button', { name: '设置分类', exact: true })
  if (await toggle.isVisible()) await toggle.click()
  await page.getByRole('tab', { name: '模块装配', exact: true }).click()
}

export async function pickEntityFile(app: ElectronApplication, page: Page, path: string) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, path)
  await page.getByRole('button', { name: /选择实体文件|更换文件/ }).click()
}
