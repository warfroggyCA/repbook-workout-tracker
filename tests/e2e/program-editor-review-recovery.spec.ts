import { expect, test, type Page } from "@playwright/test";
import {
  installNextDevelopmentRefreshControl,
  waitForHydratedReactHandler,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import {
  isCorrelatedWebKitRscPrefetchCancellation,
  observeNextRscPrefetches,
} from "../helpers/webkit-rsc-prefetch-errors";

async function signIn(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await page
    .getByPlaceholder("allowlisted email")
    .fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth + 1,
    ),
  ).toBe(true);
}

test("opens the preserved draft and expires a pre-Phase-2 review on desktop and mobile", async ({
  browserName,
  page,
}, testInfo) => {
  const errors: string[] = [];
  const prefetches = observeNextRscPrefetches(page, browserName);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const text = message.text();
    if (message.type() === "error" && !text.startsWith("Failed to load resource:")) {
      errors.push(text);
    }
  });

  await signIn(page);
  // Keep the app shell mounted while Today is prefetching its navigation links.
  // Only the two recovery checks below need to replace the document.
  const program = page.getByRole("navigation").getByRole("link", { name: "Program", exact: true });
  await waitForHydratedReactHandler(program);
  await program.click();
  const edit = page.getByRole("button", { name: "Edit this day", exact: true });
  await waitForHydratedReactHandler(edit);
  await edit.click();
  await expect(page.getByRole("heading", { name: /^Edit / })).toBeVisible();
  const name = page.getByLabel("Program name");
  // The two projects share an owner. Prove that each saves its own edit
  // before injecting the old review, even if another browser left a draft.
  const draftName = `PROGRAM-001 preserved owner draft (${testInfo.project.name})`;
  await expect(name).not.toHaveValue(draftName);
  const [save] = await Promise.all([
    page.waitForResponse(response =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === "/api/program/draft",
    ),
    name.fill(draftName),
  ]);
  expect(save.ok()).toBe(true);
  expect(await save.json()).toMatchObject({ status: "saved" });
  await expect(page.getByRole("status")).toContainText("All changes saved");

  await page.route("**/api/program/draft", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const payload = await response.json();
    if (response.ok() && payload?.draft) {
      const revision = payload.draft.revision;
      payload.draft.reviewedRevision = revision;
      payload.draft.reviewHash = "c".repeat(64);
      payload.draft.reviewSummary = {
        hash: "c".repeat(64),
        reviewedRevision: revision,
        changes: [],
        blockingErrors: [],
        cautions: [],
        recommendationRevision: 0,
        recommendationConsequences: [],
        summary: {
          weeklySetsBefore: 3,
          weeklySetsAfter: 3,
          estimatedMinutesBefore: 30,
          estimatedMinutesAfter: 30,
          muscleSetsBefore: {},
          muscleSetsAfter: {},
        },
      };
    }
    await route.fulfill({
      response,
      json: payload,
    });
  });
  await page.reload();

  await expect(page.getByRole("heading", { name: /^Edit / })).toBeVisible();
  await expect(name).toHaveValue(draftName);
  await expect(
    page.getByText("Fresh review required", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/durable draft and Program version history are unchanged/i))
    .toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry loading draft", exact: true }),
  ).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoHorizontalOverflow(page);

  await page.unroute("**/api/program/draft");
  await page.getByRole("tab", { name: "Versions", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Program versions", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page
    .getByRole("button", { name: "Check Program", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ready to publish", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Fresh review required", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Publish future Program", exact: true }),
  ).toBeEnabled();
  await page.reload();
  await expect(name).toHaveValue(draftName);
  await prefetches.settle();
  expect(errors.filter(message =>
    !isCorrelatedWebKitRscPrefetchCancellation(message, browserName, prefetches.observedUrls),
  )).toEqual([]);
});
