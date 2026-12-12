import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const evidenceDirectory = resolve("output/playwright/history-workspace/final");
const ownerEmail = "owner@example.com";
const sparseEmail = "history-workspace-sparse.e2e@example.com";

async function waitForReactHandler(locator: Locator) {
  await expect
    .poll(async () =>
      locator.evaluate((element) =>
        Object.getOwnPropertyNames(element).some((name) =>
          name.startsWith("__reactProps$"),
        ),
      ),
    )
    .toBe(true);
}

async function signIn(page: Page, email = ownerEmail) {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(email);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForReactHandler(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
}

function observeErrors(page: Page) {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    ) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      ),
    )
    .toBe(true);
}

test.beforeAll(async () => {
  await mkdir(evidenceDirectory, { recursive: true });
});

test("History workspace preserves deep links, Back and Forward, and exact detail returns", async ({
  page,
}) => {
  const errors = observeErrors(page);
  const historyRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/history") {
      historyRequests.push(`${request.method()} ${url.pathname}${url.search}`);
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.goto(
    "/history?range=all&calendarView=year&calendarDate=2026-07-10",
  );
  await page.waitForLoadState("networkidle");
  expect(
    historyRequests.filter(
      (request) =>
        request.includes("view=insights") ||
        request.includes("view=exercises") ||
        /range=(?:4w|12w|6m|1y)/.test(request),
    ),
  ).toEqual([]);

  await expect(
    page.getByRole("link", { name: "Calendar", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Calendar", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "History time period" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Training calendar", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("One thing to review", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Five questions", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", {
      name: "Exact-exercise progression",
      exact: true,
    }),
  ).toHaveCount(0);
  const desktopPageHeight = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  await page.screenshot({
    path: resolve(evidenceDirectory, "calendar-desktop.png"),
    fullPage: true,
  });
  await page.screenshot({
    path: resolve(evidenceDirectory, "calendar-desktop-viewport.png"),
  });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(
    page.getByRole("button", { name: "Expand sidebar" }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(evidenceDirectory, "calendar-desktop-review.png"),
  });
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.locator("main").screenshot({
    path: resolve(evidenceDirectory, "calendar-workspace-desktop.png"),
  });

  await page.getByRole("button", { name: "More History actions" }).click();
  await expect(
    page.getByText("History actions", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Prepare training brief", exact: true }),
  ).toHaveAttribute("href", "/export?briefRange=all#training-brief");
  await expect(
    page.getByRole("link", { name: "Downloads & backup", exact: true }),
  ).toHaveAttribute("href", "/export");
  await expect(
    page.getByRole("link", { name: "Open Archive", exact: true }),
  ).toHaveAttribute("href", "/archive");
  await page
    .getByRole("button", { name: "Add History note", exact: true })
    .click();
  const noteDialog = page.getByRole("dialog", {
    name: "Add a training note",
    exact: true,
  });
  await expect(noteDialog).toBeVisible();
  await noteDialog
    .getByRole("button", { name: "Close · keep draft", exact: true })
    .click();
  await expect(noteDialog).toHaveCount(0);

  await page.getByRole("link", { name: "Insights", exact: true }).click();
  await expect(page).toHaveURL(
    "/history?range=all&view=insights&calendarView=year&calendarDate=2026-07-10",
  );
  await expect(
    page.getByRole("link", { name: "Insights", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Current progress", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Explore your training", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Sets with missing details are marked unknown.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Training calendar", { exact: true }),
  ).toHaveCount(0);
  const rangeNavigation = page.getByRole("navigation", {
    name: "History time period",
  });
  await expect(rangeNavigation).toBeVisible();
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  const stickyRangeBox = await rangeNavigation.boundingBox();
  expect(stickyRangeBox).not.toBeNull();
  expect(stickyRangeBox!.y).toBeGreaterThanOrEqual(0);
  expect(stickyRangeBox!.y).toBeLessThanOrEqual(16);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: resolve(evidenceDirectory, "insights-desktop.png"),
    fullPage: true,
  });
  await page.locator("main").screenshot({
    path: resolve(evidenceDirectory, "insights-workspace-desktop.png"),
  });

  const progressLink = page.getByRole("link", {
    name: "See progress details",
    exact: true,
  });
  await progressLink.click();
  await expect(page).toHaveURL(
    "/history?range=all&view=insights&lens=progress&calendarView=year&calendarDate=2026-07-10",
  );
  const progressLens = page.getByRole("article", {
    name: "Progress",
    exact: true,
  });
  await expect(progressLens).toBeVisible();
  await expect(progressLens.locator('a[href="/coach"]')).toHaveCount(0);
  await expect(progressLens).not.toContainText("Possible decision:");
  await progressLens
    .getByText("Details and calculations", {
      exact: true,
    })
    .click();
  await expect(
    progressLens.getByRole("region", { name: "Details" }),
  ).toBeVisible();
  await expect(
    progressLens.getByRole("region", {
      name: "About these numbers",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Program fit", exact: true }),
  ).toHaveCount(0);

  await progressLens
    .getByRole("link", { name: "See exercise records" })
    .click();
  const exercisesUrl =
    "/history?range=all&view=exercises&calendarView=year&calendarDate=2026-07-10";
  await expect(page).toHaveURL(exercisesUrl);
  await expect(
    page.getByRole("heading", {
      name: "Exact-exercise progression",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Best observed performances",
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(evidenceDirectory, "exercises-desktop.png"),
    fullPage: true,
  });
  await page.locator("main").screenshot({
    path: resolve(evidenceDirectory, "exercises-workspace-desktop.png"),
  });

  const sourceLink = page.getByRole("link", { name: /First workout/ }).first();
  const trendId = await sourceLink.locator("xpath=ancestor::article[1]").getAttribute("id");
  expect(trendId).toMatch(/^history-trend-/);
  const trendUrl = `${exercisesUrl}#${trendId}`;
  await sourceLink.click();
  await expect(page).toHaveURL(
    /\/history\/[0-9a-f-]+\?range=all&view=exercises/,
  );
  await page.getByText("Back to history", { exact: true }).click();
  await expect(page).toHaveURL(trendUrl);
  await expect(page.locator(`#${trendId}`)).toBeInViewport();

  await page.getByRole("link", { name: "Insights", exact: true }).click();
  await expect(page).toHaveURL(
    "/history?range=all&view=insights&calendarView=year&calendarDate=2026-07-10",
  );
  await page.goBack();
  await expect(page).toHaveURL(trendUrl);
  await expect(
    page.getByRole("heading", {
      name: "Exact-exercise progression",
      exact: true,
    }),
  ).toBeVisible();
  await page.goForward();
  await expect(
    page.getByRole("heading", { name: "Current progress", exact: true }),
  ).toBeVisible();

  await page.goto(
    "/history?range=all&view=insights&lens=work-capacity&calendarView=year&calendarDate=2026-07-10",
  );
  const workCapacityLens = page.getByRole("article", {
    name: "Work capacity",
    exact: true,
  });
  await expect(workCapacityLens).toBeVisible();
  await workCapacityLens
    .getByText("Details and calculations", {
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Weekly workload", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Independent health activities", { exact: true }),
  ).toBeVisible();

  await page.goto(
    "/history?range=invalid&view=report&lens=unknown&calendarView=agenda&calendarDate=2026-02-29",
  );
  await expect(
    page.getByRole("heading", { name: "Calendar", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Training calendar", { exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history?range=all");
  await expect(
    page.getByText("Training calendar", { exact: true }),
  ).toBeVisible();
  const mobilePageHeight = await page.evaluate(
    () => document.documentElement.scrollHeight,
  );
  await page.screenshot({
    path: resolve(evidenceDirectory, "calendar-mobile.png"),
    fullPage: true,
  });
  await writeFile(
    resolve(evidenceDirectory, "page-length-reduction.json"),
    `${JSON.stringify(
      {
        baseline: {
          desktop: { viewport: "1440x900", pageHeight: 8472 },
          mobile: { viewport: "390x844", pageHeight: 15486 },
        },
        redesignedCalendar: {
          desktop: {
            viewport: "1440x900",
            pageHeight: desktopPageHeight,
            reductionPercent: Number(
              ((1 - desktopPageHeight / 8472) * 100).toFixed(1),
            ),
          },
          mobile: {
            viewport: "390x844",
            pageHeight: mobilePageHeight,
            reductionPercent: Number(
              ((1 - mobilePageHeight / 15486) * 100).toFixed(1),
            ),
          },
        },
      },
      null,
      2,
    )}\n`,
    { flag: "w" },
  );
  expect(errors).toEqual([]);
});

test("History has clear empty and sparse states without mixing activity into strength", async ({
  page,
}) => {
  const errors = observeErrors(page);
  await signIn(page, sparseEmail);
  await page.goto("/history?range=all");
  await expect(
    page.getByText("Training calendar", { exact: true }),
  ).toBeVisible();

  // The first workspace journey already verifies client-side tab navigation.
  // Open this independent empty-state case by its canonical URL so the broad
  // smoke suite tests the state itself without coupling it to a second copy of
  // the same transition.
  await page.goto("/history?range=all&view=insights");
  await expect(
    page.getByText("No independent activities were recorded in this period.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Current progress", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("0", { exact: true }).first()).toBeVisible();

  await page.goto("/activity/new");
  await page.getByLabel("Title (optional)").fill("Sparse history walk");
  await page.getByLabel("Date", { exact: true }).fill("2026-07-20");
  await page.getByLabel("Start time", { exact: true }).fill("09:00");
  await page.getByLabel("Minutes", { exact: true }).fill("30");
  const save = page.getByRole("button", {
    name: "Record activity",
    exact: true,
  });
  await waitForReactHandler(save);
  await save.click();
  await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
  const activityPath = new URL(page.url()).pathname;

  const activityReturnUrl =
    "/history?range=all&view=insights&lens=work-capacity&calendarView=month&calendarDate=2026-07-20";
  await page.goto(
    `${activityPath}?range=all&view=insights&lens=work-capacity&calendarView=month&calendarDate=2026-07-20`,
  );
  await page.getByText("Back to history", { exact: true }).click();
  await expect(page).toHaveURL(activityReturnUrl);
  await expect(
    page.getByRole("article", { name: "Work capacity", exact: true }),
  ).toBeVisible();

  await page.goto(
    "/history?range=all&calendarView=month&calendarDate=2026-07-20",
  );
  await expect(
    page.getByText("Sparse history walk", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Exercises", exact: true }).click();
  await expect(
    page.getByText("Complete workouts in this range to see exercise trends.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("No results to compare for these dates.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

async function expectHistoryViewsToFit(page: Page) {
  const views = page.getByRole("navigation", { name: "History views" });
  await expect(views).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const tabs = views.getByRole("link");
  await expect(tabs).toHaveText(["Calendar", "Insights", "Exercises"]);
  await expect(views.locator('[aria-current="page"]')).toHaveCount(1);

  // The page itself can fit while a tab truncates its label.
  const clipped = await tabs.evaluateAll((links) =>
    links.filter((link) => {
      const label = link.querySelector("span")!;
      const text = document.createRange();
      text.selectNodeContents(label);
      const bounds = link.getBoundingClientRect();
      const words = text.getBoundingClientRect();
      return (
        bounds.height < 44 ||
        label.scrollWidth > label.clientWidth + 1 ||
        label.scrollHeight > label.clientHeight + 1 ||
        words.left < bounds.left - 1 ||
        words.right > bounds.right + 1 ||
        words.top < bounds.top - 1 ||
        words.bottom > bounds.bottom + 1
      );
    }).map((link) => link.textContent),
  );
  expect(clipped).toEqual([]);
}

async function expectCalendarToFit(page: Page) {
  const calendar = page.getByRole("group", { name: "Calendar view" });
  await expect(calendar.getByRole("button")).toHaveText(["Month", "Week", "Year"]);
  await calendar.getByRole("button", { name: "Year", exact: true }).click({ trial: true });
  const fits = await calendar.evaluate((group) => {
    const card = group.closest("#history-calendar")!.getBoundingClientRect();
    return [...group.querySelectorAll("button")].every((button) => {
      const rect = button.getBoundingClientRect();
      return (
        rect.left >= card.left &&
        rect.right <= card.right &&
        button.scrollWidth <= button.clientWidth + 1
      );
    });
  });
  expect(fits).toBe(true);

  // All dates, including days rendered as buttons, should line up with
  // their neighbours. A record count must stay in its own column.
  const dates = page.locator("#history-calendar :is([data-calendar-date], time[datetime])");
  await expect(dates.first()).toBeVisible();
  const misplaced = await dates.evaluateAll((cells) =>
    cells.filter((cell, index) => {
      const rowStart = cells[index - (index % 7)];
      const top = rowStart.querySelector("span")!.getBoundingClientRect().top;
      const day = cell.querySelector("span")!.getBoundingClientRect();
      const bounds = cell.getBoundingClientRect();
      return Math.abs(day.top - top) > 1 ||
        [...cell.querySelectorAll("span")].some((span) => {
          const mark = span.getBoundingClientRect();
          return mark.width > 0 && (mark.left < bounds.left - 1 || mark.right > bounds.right + 1);
        });
    }).map((cell) => cell.getAttribute("aria-label")),
  );
  expect(misplaced).toEqual([]);
}

async function checkHistoryActions(page: Page) {
  const more = page.getByRole("button", { name: "More History actions" });
  await waitForReactHandler(more);
  await more.click();
  const popup = page.getByRole("dialog", { name: "History actions" });
  await expect(popup).toBeVisible();
  await expect(popup).toBeInViewport({ ratio: 1 });
  const fits = await popup.evaluate((el) =>
    el.scrollWidth <= el.clientWidth + 1 &&
    [...el.querySelectorAll("a, button")].every((item) => {
      const bounds = item.getBoundingClientRect();
      return !bounds.width || (
        bounds.height >= 44 &&
        item.scrollWidth <= item.clientWidth + 1 &&
        item.scrollHeight <= item.clientHeight + 1
      );
    }),
  );
  expect(fits).toBe(true);
  const archive = popup.getByRole("link", { name: "Open Archive" });
  await archive.focus();
  await expect(archive).toBeInViewport({ ratio: 1 });
  await archive.click({ trial: true });
  await page.keyboard.press("Escape");
  await expect(popup).toBeHidden();
  await expect(more).toBeFocused();
}

test("History remains operable at mobile widths and extra-large text", async ({
  page,
}) => {
  const errors = observeErrors(page);
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/history?range=all");
  await expectHistoryViewsToFit(page);
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("extra-large");

  const measurements: Record<string, unknown> = {};
  for (const viewport of [
    { name: "mobile", width: 320, height: 700 },
    { name: "large-mobile", width: 390, height: 844 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "desktop", width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    for (const path of [
      "/history?range=all",
      "/history?range=all&view=insights",
      "/history?range=all&view=exercises",
    ]) {
      await page.goto(path);
      await expectNoHorizontalOverflow(page);
      await expectHistoryViewsToFit(page);
      const rangeNavigation = page.getByRole("navigation", {
        name: "History time period",
      });
      if (path === "/history?range=all") {
        await expect(rangeNavigation).toHaveCount(0);
        await expectCalendarToFit(page);
        if (viewport.width === 320) await checkHistoryActions(page);
      } else {
        await expect(rangeNavigation).toBeVisible();
        const ranges = rangeNavigation.getByRole("link");
        await expect(ranges).toHaveCount(5);
        expect(
          await ranges.evaluateAll((links) =>
            links.every((link) =>
              link.scrollWidth <= link.clientWidth + 1 &&
              link.getBoundingClientRect().height >= 44,
            ),
          ),
        ).toBe(true);
      }
      if (path === "/history?range=all&view=insights") {
        const overviewActions = page.getByRole("link").filter({
          hasText: /^(See progress details|View exact exercises)$/,
        });
        await expect(
          page.getByRole("heading", { name: "Current progress", exact: true }),
        ).toBeVisible();
        await expect(overviewActions).toHaveCount(2);
        expect(
          (
            await overviewActions.evaluateAll((links) =>
              links.map((link) => link.getBoundingClientRect().height),
            )
          ).every((height) => height >= 44),
        ).toBe(true);
      }
      if (viewport.width >= 1024) {
        const [headingBox, sidebarBox] = await Promise.all([
          page
            .getByRole("heading", { name: "History", exact: true })
            .boundingBox(),
          page.locator("aside").boundingBox(),
        ]);
        expect(headingBox).not.toBeNull();
        expect(sidebarBox).not.toBeNull();
        expect(headingBox!.x).toBeGreaterThanOrEqual(
          sidebarBox!.x + sidebarBox!.width,
        );
      }
      const activity = page.getByRole("button", { name: "Record activity", exact: true });
      await expect(activity).toHaveAttribute("href", "/activity/new");
      expect(await activity.evaluate((el) => el.getBoundingClientRect().height))
        .toBeGreaterThanOrEqual(44);
    }
    measurements[viewport.name] = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      pageHeight: document.documentElement.scrollHeight,
      overflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
    }));
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/history?range=all");
  await page.screenshot({
    path: resolve(evidenceDirectory, "calendar-mobile-extra-large.png"),
    fullPage: true,
  });
  await page.goto("/history?range=all&view=insights");
  await page.screenshot({
    path: resolve(evidenceDirectory, "insights-mobile-extra-large.png"),
    fullPage: true,
  });
  await page.goto("/history?range=all&view=exercises");
  await page.screenshot({
    path: resolve(evidenceDirectory, "exercises-mobile-extra-large.png"),
    fullPage: true,
  });
  await writeFile(
    resolve(evidenceDirectory, "measurements.json"),
    `${JSON.stringify(measurements, null, 2)}\n`,
    { flag: "w" },
  );
  expect(errors).toEqual([]);
});

test("Coach clarity links a pattern to evidence, preserves old reviews, and recovers from failed updates", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, "coach-clarity.e2e@example.com");
  await page.goto("/history");
  await expect(
    page.getByText("One thing to review", { exact: true }),
  ).toHaveCount(0);
  const pattern = page
    .locator("summary")
    .filter({ hasText: "Coach example calf raises: skipped in 3" });
  await pattern.click();
  const patternDetails = pattern.locator("xpath=ancestor::details[1]");
  await expect(
    patternDetails.getByRole("link", { name: /Example leg workout/ }),
  ).toHaveCount(4);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: resolve(evidenceDirectory, "coach-pattern-320.png"),
    fullPage: true,
  });
  await patternDetails
    .getByRole("link", { name: "Ask Coach about this" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Question for Coach" }),
  ).toHaveValue(/calf raises/);
  await expect(
    page.getByText("No proposed changes waiting.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "This older review may use calculations that have since changed.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Synthetic older review for freshness verification."),
  ).toBeHidden();
  await page.getByText(/Read the saved review/).click();
  await expect(
    page.getByText("Synthetic older review for freshness verification."),
  ).toBeVisible();
  await page.getByText(/Read the saved review/).click();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: resolve(evidenceDirectory, "coach-older-review-320.png"),
    fullPage: true,
  });
  let reject = true;
  await page.route("**/coach?pattern=*", async (route) => {
    if (
      reject &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      reject = false;
      await route.fulfill({
        status: 503,
        contentType: "text/plain",
        body: "Synthetic unavailable service",
      });
    } else await route.continue();
  });
  await page
    .getByRole("button", { name: "Update summary", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Your training summary" })
      .getByRole("alert"),
  ).toContainText("couldn't finish");
  await expect(
    page.getByRole("textbox", { name: "Question for Coach" }),
  ).toHaveValue(/calf raises/);
  await expect(page.getByText(/Read the saved review/)).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
  await page
    .getByRole("button", { name: "Update summary", exact: true })
    .click();
  await expect(
    page.getByText("Your summary is updated.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Synthetic older review for freshness verification."),
  ).toHaveCount(0);
  await expect(
    page.getByText("No proposed changes waiting.", { exact: true }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: resolve(evidenceDirectory, "coach-current-320.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 834, height: 1112 });
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: resolve(evidenceDirectory, "coach-current-tablet.png"),
    fullPage: true,
  });
});
