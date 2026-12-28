import { defineConfig } from '@playwright/test'
import { resolve } from 'node:path'
process.env.BLUECAFE_TEST_DATA ||= resolve('.data/test-' + Date.now())
process.env.BLUECAFE_DATA_DIR = process.env.BLUECAFE_TEST_DATA
const port = process.env.BLUECAFE_EDITOR_PORT || '4893'
const baseURL = 'http://127.0.0.1:' + port
export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 180000,
  expect: { timeout: 15000 },
  reporter: 'list',
  use: {
    baseURL,
    actionTimeout: 9000,
    screenshot: 'only-on-failure',
    headless: true,
    viewport: { width: 1540, height: 960 },
    launchOptions: {
      args:
        process.env.BLUECAFE_TEST_VULKAN === '1'
          ? [
              '--enable-gpu',
              '--ignore-gpu-blocklist',
              '--use-angle=vulkan',
              '--enable-features=Vulkan',
              '--disable-vulkan-surface',
            ]
          : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
    },
  },
  webServer: {
    command: 'pnpm test-server',
    url: baseURL + '/api/health',
    timeout: 150000,
    reuseExistingServer: false,
    env: {
      BLUECAFE_EDITOR_PORT: port,
      BLUECAFE_PORT: process.env.BLUECAFE_PORT || '4894',
      BLUECAFE_DATA_DIR: process.env.BLUECAFE_DATA_DIR,
    },
  },
})
