import { expect, test, type Page } from "@playwright/test";
import {
  installNextDevelopmentRefreshControl,
  openNativeDetails,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import { observeGauntletPageErrors } from "../helpers/v2-gauntlet-a-errors";
import {
  V2_H02_EMAIL,
  V2_H02_IDS,
} from "../helpers/v2-h02-cadence-targets-time-constants";

const EXPECTED_FIXTURE_RSC_PATHS = new Set(["/activity/new"]);

async function signIn(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(V2_H02_EMAIL);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.waitForLoadState("networkidle");
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )).toBeLessThanOrEqual(1);
}

async function applyEnlargedText(page: Page, enabled: boolean) {
  if (!enabled) return;
  await page.evaluate(() => {
    document.documentElement.dataset.fontSize = "extra-large";
  });
}

async function expectedCompleteWeekAverage(page: Page) {
  const weekday = await page.evaluate(() =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Toronto",
      weekday: "short",
    }).format(new Date()),
  );
  // A four-week range that begins on Monday contains four complete weeks.
  // Every other weekday has three complete Monday-Sunday weeks because the
  // partial first and current weeks remain excluded by the product contract.
  // Tuesday is distinct: the -23-day fixture session falls in the first
  // partial week and the -1-day session falls in the current partial week.
  const expectedByWeekday: Record<string, string> = {
    Mon: "1.25",
    Tue: "1",
    Wed: "1.33",
    Thu: "1.33",
    Fri: "1.33",
    Sat: "1.33",
    Sun: "1.33",
  };
  const expected = expectedByWeekday[weekday];
  if (!expected) throw new Error(`Unsupported Toronto weekday: ${weekday}`);
  return expected;
}

test("keeps calendar cadence and planned-set outcomes separate and trustworthy", async ({
  browserName,
  page,
}) => {
  await signIn(page);
  const pageErrors = observeGauntletPageErrors(
    page,
    browserName,
    [],
    EXPECTED_FIXTURE_RSC_PATHS,
  );
  const mutationRequests: string[] = [];
  page.on("request", (request) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method())) {
      mutationRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const narrowMobile = (page.viewportSize()?.width ?? 0) <= 320;

  await page.goto("/history?view=insights&range=4w");
  await applyEnlargedText(page, narrowMobile);
  await expect(
    page.getByRole("link", { name: "Insights", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 3, name: "Current progress" })).toBeVisible();
  const reportMeasurements = page.locator("details").filter({
    hasText: "More report measurements",
  });
  await openNativeDetails(reportMeasurements);
  const expectedCadence = await expectedCompleteWeekAverage(page);
  await expect(page.getByText("Workouts per complete week").locator("..")).toContainText(expectedCadence);
  await expect(page.getByText("Median workout gap").locator("..")).toContainText("5.5 days");
  await expect(page.getByText("Current workout gap").locator("..")).toContainText("1 day");
  await expect(page.getByText(/Current preference: 3 sessions per week/)).toBeVisible();
  await expect(page.getByText(/does not measure how closely you followed older plans/)).toBeVisible();
  await expect(page.getByText("Program-day exposure", { exact: true })).toBeVisible();
  await expect(page.getByRole("listitem").filter({
    hasText: "Push renamed / Strength A",
  })).toBeVisible();
  await expect(page.getByRole("listitem").filter({
    hasText: "Strength B",
  })).toBeVisible();
  await expect(page.getByText(/2 completed workouts are not linked to a Program day/)).toBeVisible();

  await expect(page.getByRole("heading", { level: 3, name: "Planned set outcomes" })).toBeVisible();
  await expect(page.getByText("Below", { exact: true }).locator("..")).toContainText("1");
  await expect(page.getByText("At", { exact: true }).locator("..")).toContainText("2");
  await expect(page.getByText("Above", { exact: true }).locator("..")).toContainText("1");
  await expect(page.getByText("Unknown", { exact: true }).locator("..")).toContainText("1");
  await expect(
    page.getByText(/4 of 5 sets had enough detail to compare \(80%\)/),
  ).toBeVisible();
  await expect(
    page.getByText(/Of those sets, 75% were at or above target/),
  ).toBeVisible();
  if (narrowMobile) await expectNoHorizontalOverflow(page);

  await page.goto(`/history/${V2_H02_IDS.firstSession}`);
  await applyEnlargedText(page, narrowMobile);
  await expect(page.getByText(/1 at target · 1 below target/).first()).toBeVisible();
  await expect(page.getByText("Below target", { exact: true })).toBeVisible();
  await expect(page.getByText("At target", { exact: true })).toBeVisible();
  if (narrowMobile) await expectNoHorizontalOverflow(page);

  await page.goto(`/history/${V2_H02_IDS.dateOnlySession}`);
  await applyEnlargedText(page, narrowMobile);
  await expect(page.getByText(/Time and duration unknown/)).toBeVisible();
  await expect(
    page.getByText(/1 planned set could not be assessed against a target/).first(),
  ).toBeVisible();
  await expect(page.getByText(/2 working sets/)).toBeVisible();
  await expect(page.getByText("Target comparison unavailable", { exact: true })).toHaveCount(1);
  await expect(page.getByText(/^(At target|Below target|Above target|Target comparison unavailable)$/)).toHaveCount(1);
  if (narrowMobile) {
    await expectNoHorizontalOverflow(page);
    // The page can fit while the target badge pushes a set outside its own card.
    const set = page.locator(`#performed-set-${V2_H02_IDS.unsupportedTargetSet}`);
    const measurement = set.getByText("100 lb × 8 reps", { exact: true });
    const comparison = set.getByText("Target comparison unavailable", { exact: true });
    await expect(measurement).toBeVisible();
    await expect(comparison).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await measurement.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    })).toBe(1);
    expect(await set.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(await comparison.evaluate((node) =>
      node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1,
    )).toBe(true);
  }

  await page.goto("/coach");
  await applyEnlargedText(page, narrowMobile);
  await expect(
    page.getByText("Sets with enough detail to compare", { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Coaching tools", { exact: true })).toBeVisible();

  if (narrowMobile) await expectNoHorizontalOverflow(page);

  expect(mutationRequests).toEqual([]);
  await pageErrors.expectNoUnexpected();
});
