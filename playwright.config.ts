import { defineConfig, devices } from "@playwright/test";

const isCI = Boolean(process.env.CI);
// Program tests use 3100. Concurrent readiness checks must never share their
// stateful server, including when two fresh web servers start at once.
const port = 3101;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: [
    "system-theme.spec.ts",
    "workout-feedback.spec.ts",
    "workout-rehearsal.spec.ts",
    "froggy-playback.spec.ts",
    "production-recovery.spec.ts",
    "optimized-route-matrix.spec.ts",
    // Restoring sample History queues progression jobs. The smoke suite
    // needs exactly the one seeded job for its concurrent drainers.
    "history-calendar.spec.ts",
    "history-workspace.spec.ts",
    "program-editor.spec.ts",
    "program-editor-core.spec.ts",
    "program-editor-review-recovery.spec.ts",
    "program-editor-disabled.spec.ts",
    "plate-machine-guidance.spec.ts",
    "stage3-durable-workout.spec.ts",
    "stage3-mobile-calibration.spec.ts",
    "stage5-workout-guidance.spec.ts",
    "stage6-workout-simulation.spec.ts",
    "stage7-residual-ux.spec.ts",
    "replacement-mobile-keyboard.spec.ts",
    "superset-equipment-preparation.spec.ts",
    "active-workout-add-exercise.spec.ts",
    "active-workout-north-star-phase0.spec.ts",
    "active-workout-north-star-phase5.spec.ts",
    "post-v2-p1-timing-recovery.spec.ts",
    "v2-t01-recording-truth.spec.ts",
    "v2-t02-acknowledgement-correction.spec.ts",
    "v2-t03-planned-order.spec.ts",
    "v2-t04-warmup-occurrences.spec.ts",
    "v2-t05-execution-semantics.spec.ts",
    "v2-t06-preview-start.spec.ts",
    "v2-u01-active-workout-hierarchy.spec.ts",
    "v2-u02-exception-context.spec.ts",
    "v2-u03-future-program.spec.ts",
    "v2-gauntlet-a-recovery.spec.ts",
    "v2-h01-performed-first-history.spec.ts",
    "v2-h02-cadence-targets-time.spec.ts",
    "v2-h03-evidence-identity.spec.ts",
    "v2-h04-pain-consistency.spec.ts",
    "v2-h05-evidence-linked-review.spec.ts",
    "v2-gauntlet-b-live-workout.spec.ts",
    "v2-a01-analysis-package.spec.ts",
    "v2-a02-provider-neutral-instructions.spec.ts",
    "v2-a03-typed-response-schema.spec.ts",
    "v2-a04-ai-response-validation.spec.ts",
    "v2-a05-selective-review-bridge.spec.ts",
    "v2-d02-support-bundle.spec.ts",
    "v2-r01-lifecycle-audit.spec.ts",
    "pii01-program-import.spec.ts",
  ],
  outputDir: "./output/playwright/test-results",
  fullyParallel: false,
  workers: 1,
  // Stateful journeys share one fresh disposable DB. After a CI failure, rerun
  // the suite to get another fresh DB instead of continuing from partial state.
  maxFailures: isCI ? 1 : 0,
  retries: 0,
  timeout: isCI ? 120_000 : 60_000,
  expect: { timeout: isCI ? 30_000 : 10_000 },
  reporter: [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  webServer: {
    // Next recommends exercising Playwright against the production build. It
    // also keeps Fast Refresh from invalidating server actions mid-journey.
    command:
      `env E2E_PORT=${port} AUTH_GITHUB_ID=local-e2e-client AUTH_GITHUB_SECRET=local-e2e-secret node scripts/run-e2e-server.mjs --production`,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    url: `${baseURL}/sign-in`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
