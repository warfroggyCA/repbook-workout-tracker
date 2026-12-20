import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import playwrightConfig from "../../playwright.config";
import editorConfig from "../../playwright.program-editor.config";
import calendarConfig from "../../playwright.history-calendar.config";
import iphoneConfig from "../../playwright.live-workout-iphone.config";
import programConfig from "../../playwright.program-editor-cross-browser.config";
import rehearsalConfig from "../../playwright.workout-rehearsal.config";
import browserGroups from "../../scripts/production-browser-groups.json";

const require = createRequire(import.meta.url);
const { load } = require("js-yaml") as {
  load: (source: string) => unknown;
};

type WorkflowStep = {
  name: string;
  id?: string;
  run?: string;
  "continue-on-error"?: boolean;
  env?: Record<string, string>;
};

type Workflow = {
  on: {
    push: { branches: string[] };
    pull_request: unknown;
    workflow_dispatch: unknown;
  };
  jobs: Record<
    string,
    {
      needs?: string[];
      steps: WorkflowStep[];
      strategy?: { "fail-fast"?: boolean; matrix?: { group?: string[] } };
    }
  >;
};

type MaintenanceWorkflow = {
  on: {
    schedule: Array<{ cron: string }>;
    workflow_dispatch: unknown;
  };
  permissions: Record<string, string>;
  jobs: Record<string, { steps: WorkflowStep[] }>;
};

type PackageJson = {
  scripts?: Record<string, string>;
};

describe("production readiness workflow contract", () => {
  it("isolates baseline and Program databases when their local servers start together", () => {
    const baseURL = "http://127.0.0.1:3101";
    expect(playwrightConfig).toMatchObject({
      use: { baseURL },
      webServer: {
        command: expect.stringContaining("E2E_PORT=3101 "),
        url: `${baseURL}/sign-in`,
        reuseExistingServer: false,
      },
    });
    expect(editorConfig.use?.baseURL).toBe("http://127.0.0.1:3100");
  });

  it("keeps the touch WebKit workout check on its own disposable server", () => {
    expect(iphoneConfig.webServer).toEqual(playwrightConfig.webServer);
    expect(iphoneConfig.use).toMatchObject({
      baseURL: playwrightConfig.use?.baseURL,
      browserName: "webkit",
      isMobile: true,
      hasTouch: true,
    });
  });

  it("runs branch pushes only for main while retaining the PR gate", async () => {
    const source = await readFile(
      ".github/workflows/production-readiness.yml",
      "utf8",
    );
    const workflow = load(source) as Workflow;

    expect(workflow.on.push.branches).toEqual(["main"]);
    expect(workflow.on).toHaveProperty("pull_request");
    expect(workflow.on).toHaveProperty("workflow_dispatch");
  });

  it("keeps every candidate on the strict dependency audit without an exception branch", async () => {
    const source = await readFile(
      ".github/workflows/production-readiness.yml",
      "utf8",
    );
    const workflow = load(source) as Workflow;
    const audit = workflow.jobs.core.steps.find(
      (step) => step.name === "Review production and development dependencies",
    );

    expect(audit?.run).toBe("npm run audit:check");
    expect(audit?.["continue-on-error"]).not.toBe(true);
    expect(audit?.env?.CANDIDATE_REVIEW).toBeUndefined();
    expect(source).not.toContain("--candidate-review");
  });

  it("requires core checks and the complete parallel browser matrix", async () => {
    const source = await readFile(
      ".github/workflows/production-readiness.yml",
      "utf8",
    );
    const workflow = load(source) as Workflow;
    const coreSteps = workflow.jobs.core.steps;
    const documentation = coreSteps.find(
      (step) => step.name === "Validate current documentation links",
    );
    const browserRegistry = coreSteps.find(
      (step) => step.name === "Validate protected browser group coverage",
    );
    const isolatedPerformance = coreSteps.find(
      (step) => step.name === "Run isolated production performance budgets",
    );
    const buildIndex = coreSteps.findIndex((step) => step.run === "npm run build");
    const bundleIndex = coreSteps.findIndex(
      (step) => step.run === "npm run test:performance:bundles",
    );
    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(bundleIndex).toBeGreaterThan(buildIndex);
    const coverage = coreSteps.find(
      (step) =>
        step.name === "Run unit, database, race, failure, and coverage checks",
    );
    const browserSteps = workflow.jobs.browser.steps;
    const browserBuild = browserSteps.find(
      (step) => step.name === "Build production application",
    );
    const browserGroup = browserSteps.find(
      (step) => step.name === "Run protected browser group",
    );
    const collector = workflow.jobs.verify;

    expect(documentation?.run).toBe("npm run docs:check");
    expect(browserRegistry?.run).toBe("npm run ci:browser-groups:check");
    expect(isolatedPerformance?.run).toBe(
      "npm run test:performance:isolated",
    );
    expect(coverage?.run).toBe("npm run test:coverage:ci");
    expect(workflow.jobs.browser.strategy?.["fail-fast"]).toBe(false);
    expect(workflow.jobs.browser.strategy?.matrix?.group).toHaveLength(6);
    expect(browserBuild?.run).toBe("npm run build");
    expect(browserGroup?.run).toBe(
      'node scripts/run-production-browser-group.mjs "${{ matrix.group }}"',
    );
    expect(collector.needs).toEqual([
      "postgres-integration",
      "core",
      "browser",
      "candidate-package",
    ]);
  });

  it("measures the unchanged performance ceiling without parallel test contention", async () => {
    const packageJson = JSON.parse(
      await readFile("package.json", "utf8"),
    ) as PackageJson;

    expect(packageJson.scripts?.["test:performance:isolated"]).toBe(
      "vitest run tests/unit/performance-budgets-db.test.ts --maxWorkers=1 --no-file-parallelism",
    );
    expect(packageJson.scripts?.["test:coverage:ci"]).toBe(
      "vitest run --coverage --exclude tests/unit/performance-budgets-db.test.ts",
    );
    expect(packageJson.scripts?.["test:e2e:v2-t06"]).toBe(
      "playwright test --config=playwright.v2-t06.config.ts --project=desktop-chromium && V2_T06_PORT=3136 playwright test --config=playwright.v2-t06.config.ts --project=narrow-mobile-webkit",
    );
    expect(packageJson.scripts?.["test:e2e:v2-h03"]).toBe(
      "playwright test --config=playwright.v2-h03.config.ts --project=desktop-chromium && V2_H03_PORT=3144 playwright test --config=playwright.v2-h03.config.ts --project=narrow-mobile-webkit",
    );
    expect(packageJson.scripts?.["test:e2e:v2-h04"]).toBe(
      "playwright test --config=playwright.v2-h04.config.ts --project=desktop-chromium && V2_H04_PORT=3146 playwright test --config=playwright.v2-h04.config.ts --project=narrow-mobile-webkit",
    );
    expect(packageJson.scripts?.["test:e2e:v2-h05"]).toBe(
      "playwright test --config=playwright.v2-h05.config.ts --project=desktop-chromium && V2_H05_PORT=3148 playwright test --config=playwright.v2-h05.config.ts --project=narrow-mobile-webkit",
    );
    expect(
      packageJson.scripts?.["test:e2e:active-workout-north-star"],
    ).toBe(
      "env ACTIVE_WORKOUT_PHASE0_CONTRACT_FIXTURE=0 ACTIVE_WORKOUT_NORTH_STAR_PORT=3175 playwright test --config=playwright.active-workout-north-star.config.ts --grep-invert='equipment-decision baseline|Phase 4 equipment-unavailable decision|Phase 6 configuration-incomplete decision' && env ACTIVE_WORKOUT_PHASE0_CONTRACT_FIXTURE=1 ACTIVE_WORKOUT_NORTH_STAR_PORT=3176 playwright test --config=playwright.active-workout-north-star.config.ts --grep='equipment-decision baseline' && env ACTIVE_WORKOUT_PHASE0_CONTRACT_FIXTURE=0 ACTIVE_WORKOUT_PHASE4_EQUIPMENT_CONFLICT_FIXTURE=1 ACTIVE_WORKOUT_NORTH_STAR_PORT=3177 playwright test --config=playwright.active-workout-north-star.config.ts --grep='Phase 4 equipment-unavailable decision' && env ACTIVE_WORKOUT_PHASE0_CONTRACT_FIXTURE=0 ACTIVE_WORKOUT_PHASE6_CONFIGURATION_INCOMPLETE_FIXTURE=1 ACTIVE_WORKOUT_NORTH_STAR_PORT=3178 playwright test --config=playwright.active-workout-north-star.config.ts --grep='Phase 6 configuration-incomplete decision'",
    );
  });

  it("isolates History restores from the single progression job and from the next browser", () => {
    const spec = "history-calendar.spec.ts";
    expect(playwrightConfig.testIgnore).toContain(spec);
    expect(calendarConfig.testMatch).toBe(spec);
    const group = browserGroups.groups.find(({ name }) => name === "baseline-history");
    expect(group?.scripts).toContain("test:e2e:history-calendar");
    const projects = calendarConfig.projects ?? [];
    expect(projects.map(({ name }) => name)).toEqual([
      "history-calendar-chromium", "history-calendar-webkit",
    ]);
    const urls = projects.map(({ use }) => use?.baseURL);
    expect(new Set(urls).size).toBe(2);
    expect(calendarConfig.webServer).toEqual(urls.map((url) => expect.objectContaining({
      url: `${url}/sign-in`,
      reuseExistingServer: false,
    })));
  });

  it("starts the Program cycle journey with a disposable database per browser", () => {
    const group = browserGroups.groups.find(({ name }) => name === "program");
    expect(group?.scripts).toContain("test:e2e:program-editor-cross-browser");
    expect(programConfig.testMatch).toContain("program-page-repair.spec.ts");
    const projects = programConfig.projects ?? [];
    expect(projects.map(({ name }) => name)).toEqual(["chromium", "firefox", "webkit"]);
    const urls = projects.map(({ use }) => new URL(use?.baseURL ?? ""));
    expect(new Set(urls.map(({ port }) => port)).size).toBe(3);
    expect(programConfig.webServer).toEqual(urls.map(({ origin, port }) => expect.objectContaining({
      command: expect.stringContaining(`E2E_PORT=${port} `),
      url: `${origin}/sign-in`,
      reuseExistingServer: false,
    })));
  });

  it("runs workout rehearsal only with its dedicated fixture in both protected browsers", async () => {
    const spec = "workout-rehearsal.spec.ts";
    const script = "test:e2e:workout-rehearsal";
    const packageJson = JSON.parse(await readFile("package.json", "utf8")) as PackageJson;
    const group = browserGroups.groups.find(({ name }) => name === "workout-remediation");

    expect(playwrightConfig.testIgnore).toContain(spec);
    expect(rehearsalConfig.testMatch).toBe(spec);
    expect(rehearsalConfig.webServer).toMatchObject({
      command: expect.stringContaining("--workout-rehearsal"),
    });
    expect(group?.scripts).toContain(script);
    for (const browser of ["chromium", "webkit"]) {
      expect(rehearsalConfig.projects).toContainEqual(expect.objectContaining({ name: browser }));
      expect(packageJson.scripts?.[script]).toContain(
        `playwright test --config=playwright.workout-rehearsal.config.ts --project=${browser}`,
      );
    }
  });

  it("keeps dedicated v2 browser gates out of the stateful smoke journey", () => {
    expect(playwrightConfig.testIgnore).toEqual(
      expect.arrayContaining([
        "v2-t01-recording-truth.spec.ts",
        "v2-t02-acknowledgement-correction.spec.ts",
        "v2-t03-planned-order.spec.ts",
        "v2-t04-warmup-occurrences.spec.ts",
        "v2-t05-execution-semantics.spec.ts",
        "v2-t06-preview-start.spec.ts",
        "v2-u03-future-program.spec.ts",
        "v2-gauntlet-a-recovery.spec.ts",
        "v2-h02-cadence-targets-time.spec.ts",
        "v2-h03-evidence-identity.spec.ts",
        "v2-h04-pain-consistency.spec.ts",
        "v2-h05-evidence-linked-review.spec.ts",
        "v2-d02-support-bundle.spec.ts",
        "v2-r01-lifecycle-audit.spec.ts",
        "active-workout-north-star-phase0.spec.ts",
        "active-workout-north-star-phase5.spec.ts",
      ]),
    );
  });
});

describe("production maintenance workflow contract", () => {
  it("uses one hourly read-only scheduler without publishing production responses", async () => {
    const source = await readFile(
      ".github/workflows/production-maintenance.yml",
      "utf8",
    );
    const workflow = load(source) as MaintenanceWorkflow;
    const steps = workflow.jobs.maintain.steps;
    const maintenanceRuns = steps
      .map((step) => step.run ?? "")
      .filter((run) => run.includes("/api/maintenance/"));

    expect(workflow.on.schedule).toEqual([{ cron: "17 * * * *" }]);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(maintenanceRuns).toHaveLength(3);
    expect(source).toContain("secrets.MAINTENANCE_SECRET");
    expect(source).toContain("vars.PRODUCTION_BASE_URL");
    expect(source).not.toMatch(/issues:\s*write/);
    expect(source).not.toContain("github-script");
    expect(source).not.toMatch(/\bcat\s+[^\n]*response/);
    expect(source).not.toContain("--fail-with-body");
    expect(source).not.toContain("--show-error");
    expect(source).not.toContain("jq ");
    expect(source.match(/2>\/dev\/null/g)).toHaveLength(3);
    expect(source.match(/steps\.configuration\.outcome == 'success'/g)).toHaveLength(2);
  });
});
