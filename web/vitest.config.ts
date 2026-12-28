import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    testTimeout: 120000,
    hookTimeout: 120000,
    maxWorkers: 3,
  },
})
