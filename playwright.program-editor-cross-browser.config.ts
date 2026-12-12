import { defineConfig, devices } from "@playwright/test";

// Completing the schedule saves attendance and the next cycle. Each browser
// must begin with the same untouched Program in its own disposable database.
const chromiumPort = Number.parseInt(process.env.PROGRAM_EDITOR_CHROMIUM_PORT ?? "3190", 10);
const firefoxPort = Number.parseInt(process.env.PROGRAM_EDITOR_FIREFOX_PORT ?? "3191", 10);
const webkitPort = Number.parseInt(process.env.PROGRAM_EDITOR_WEBKIT_PORT ?? "3195", 10);

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["program-editor-core.spec.ts", "program-page-repair.spec.ts"],
  outputDir: "./output/playwright/program-editor-cross-browser",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${chromiumPort}` },
    },
    {
      name: "firefox",
      use: { ...devices["Desktop Firefox"], baseURL: `http://127.0.0.1:${firefoxPort}` },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], baseURL: `http://127.0.0.1:${webkitPort}` },
    },
  ],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [chromiumPort, firefoxPort, webkitPort].map((port) => ({
    command: `env E2E_PORT=${port} node scripts/run-e2e-server.mjs --production`,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    url: `http://127.0.0.1:${port}/sign-in`,
    reuseExistingServer: false,
    timeout: 180_000,
  })),
});
