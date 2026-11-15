import { defineConfig } from '@playwright/test'

process.env.CHATSUPI_TEST_BACKGROUND ??= '1'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.electron.spec.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
})
