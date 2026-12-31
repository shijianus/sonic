import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { chromium, defineConfig, devices } from '@playwright/test'

const gatewayURL = 'http://127.0.0.1:8788'
const mockURL = `http://127.0.0.1:${Number(process.env.E2E_PORT || 4173)}`
const systemChrome = process.platform === 'win32' && process.env.ProgramFiles &&
  existsSync(join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'))
const channel = process.env.E2E_CHANNEL || (!process.env.E2E_CHROMIUM_EXECUTABLE &&
  !existsSync(chromium.executablePath()) && systemChrome ? 'chrome' : undefined)

/**
 * 浏览器 E2E 配置（SONIC-P1-01 / P1-02）。
 *
 * 默认使用 `player/dist` + 本地 Mock；网关联调通过 npm run dev 构建并启动 Pages。
 * 两种模式都只使用本地生成的 WAV，不使用真实 CDN、OAuth、上游音源。
 * 本地可用 E2E_CHANNEL=chrome 或 E2E_CHROMIUM_EXECUTABLE 指定 Chromium。
 */
export const createPlaywrightConfig = (localGateway: boolean) => defineConfig({
  testDir: localGateway ? './e2e/gateway' : './e2e/specs',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI
    ? [['list'], ['html', { open: 'never', outputFolder: 'e2e-report' }],
        ['json', { outputFile: 'e2e-results/results.json' }]]
    : [['list']],
  outputDir: localGateway && !process.env.CI ? '../.wrangler/e2e-playback' : 'e2e-results',
  use: {
    baseURL: localGateway ? gatewayURL : mockURL,
    locale: 'en-US',
    timezoneId: 'UTC',
    // 默认减少装饰动效以稳定布局检查，封面飞行用例单独验证默认动效。
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: localGateway || process.env.CI || process.env.E2E_CAPTURE_SCREENSHOTS === '1' ? 'on' : 'only-on-failure',
    video: 'off',
    launchOptions: {
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
      ...(process.env.E2E_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE }
        : {}),
    },
    ...(channel ? { channel } : {}),
  },
  projects: [
    {
      name: 'desktop-chromium',
      testIgnore: /responsive\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'mobile-chromium',
      testMatch: [/responsive\.spec\.ts/, /search-timeout\.spec\.ts/],
      use: { ...devices['Pixel 7'], ...(localGateway ? { viewport: { width: 390, height: 844 } } : {}) },
    },
  ],
  webServer: localGateway ? {
    command: 'npm --prefix .. run dev -- --binding SONIC_CONTENT_POLICY=strict-allowlist --binding SONIC_ALLOWED_SOURCES=synthetic --binding SONIC_ENABLE_SYNTHETIC_TEST_SOURCE=1 --binding SONIC_ENABLE_LOCAL_ENGINE=0 --binding SONIC_ENABLE_FREE_CROSS_MATCH=0 --binding SONIC_RECOMMEND_OFFLINE=1',
    url: `${gatewayURL}/api/access/session`,
    reuseExistingServer: false,
    env: {
      CI: '1', VITE_ROUTER_MODE: 'hash', WRANGLER_SEND_METRICS: 'false',
      CLOUDFLARE_CF_FETCH_ENABLED: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
    },
    stdout: 'pipe',
    timeout: 480_000,
  } : {
    command: 'node e2e/mock-server.mjs',
    url: `${mockURL}/api/sonic/engine/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})

export default createPlaywrightConfig(process.env.E2E_LOCAL_GATEWAY === '1')
