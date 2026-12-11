import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 65_000,
  use: {
    baseURL: process.env.FLASHSTUDY_URL || 'http://127.0.0.1:38399',
    channel: process.env.FLASHSTUDY_BROWSER || 'msedge',
    viewport: { width: 1440, height: 1000 },
    permissions: ['clipboard-read','clipboard-write'],
    acceptDownloads: true,
  },
})

