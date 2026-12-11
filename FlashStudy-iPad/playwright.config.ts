import { defineConfig, devices } from '@playwright/test'

const webkit=process.env.FLASHSTUDY_ENGINE==='webkit'
export default defineConfig({
  testDir:'./tests',testMatch:'*.spec.ts',workers:1,timeout:110_000,
  use:{
    ...devices['iPad Pro 11'],
    browserName:webkit?'webkit':'chromium',
    channel:webkit?undefined:'msedge',
    baseURL:process.env.FLASHSTUDY_IPAD_URL||'https://127.0.0.1:17453',
    ignoreHTTPSErrors:true,acceptDownloads:true,
    launchOptions:webkit||!process.env.FLASHSTUDY_CERT_SPKI?{}:{
      args:['--ignore-certificate-errors-spki-list='+process.env.FLASHSTUDY_CERT_SPKI],
    },
  },
})

