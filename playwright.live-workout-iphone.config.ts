import { defineConfig, devices } from "@playwright/test";
import baseConfig from "./playwright.config";

export default defineConfig({
  ...baseConfig,
  testMatch: "workout-smoke.spec.ts",
  grep: [
    /keeps every active-workout route reachable with one scroll surface/,
    /keeps the final set acknowledgement visible through background return/,
  ],
  outputDir: "./output/playwright/live-workout-iphone",
  use: {
    ...baseConfig.use,
    ...devices["iPhone 13"],
    browserName: "webkit",
    trace: "on",
    screenshot: "on",
    video: "retain-on-failure",
  },
});
