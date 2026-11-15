import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { include: ['packages/**/*.test.ts', 'apps/desktop/src/renderer/src/chat/*.test.ts'], environment: 'node', clearMocks: true },
})
