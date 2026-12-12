import { defineConfig, devices } from "@playwright/test";

// The skip/undo test ends with a resumable workout. The other browser
// needs its own owner history to exercise Start from the same initial state.
const chromiumPort = Number.parseInt(process.env.V2_T03_PORT ?? "3132", 10);
const webkitPort = Number.parseInt(process.env.V2_T03_WEBKIT_PORT ?? "3194", 10);

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["v2-t03-planned-order.spec.ts"],
  outputDir: "./output/playwright/v2-t03/test-results",
  fullyParallel: false,
  workers: 1,
  maxFailures: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    locale: "en-CA",
    timezoneId: "America/Toronto",
    trace: "on",
    screenshot: "on",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${chromiumPort}` },
    },
    {
      name: "mobile-webkit",
      use: {
        ...devices["iPhone 13"],
        baseURL: `http://127.0.0.1:${webkitPort}`,
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  webServer: [chromiumPort, webkitPort].map((port) => ({
    command: `env E2E_PORT=${port} AUTH_GITHUB_ID=local-e2e-client AUTH_GITHUB_SECRET=local-e2e-secret node scripts/run-e2e-server.mjs --production`,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    url: `http://127.0.0.1:${port}/sign-in`,
    reuseExistingServer: false,
    timeout: 180_000,
  })),
});
