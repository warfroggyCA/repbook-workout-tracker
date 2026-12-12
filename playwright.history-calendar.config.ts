import { defineConfig, devices } from "@playwright/test";

// The sample history and activity tests leave restored records behind.
// Use a fresh disposable database for each browser, including focused runs.
const chromiumPort = Number.parseInt(process.env.HISTORY_CALENDAR_PORT ?? "3188", 10);
const webkitPort = Number.parseInt(process.env.HISTORY_CALENDAR_WEBKIT_PORT ?? "3189", 10);

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "history-calendar.spec.ts",
  outputDir: "./output/playwright/history-calendar",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "history-calendar-chromium",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `http://127.0.0.1:${chromiumPort}`,
        timezoneId: "Pacific/Kiritimati",
      },
    },
    {
      name: "history-calendar-webkit",
      use: {
        ...devices["iPhone 13"],
        baseURL: `http://127.0.0.1:${webkitPort}`,
        timezoneId: "Pacific/Kiritimati",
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
