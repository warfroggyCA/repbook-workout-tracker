import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { resolve } from "node:path";
import {
  installNextDevelopmentRefreshControl,
  openNativeDetails,
  waitForEquipmentSelectionsToSettle,
  waitForHydratedReactHandler,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import {
  isCorrelatedWebKitRscPrefetchCancellation,
  observeNextRscPrefetches,
} from "../helpers/webkit-rsc-prefetch-errors";

test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
}

async function startDayA(page: Page) {
  const alternateDays = page.getByTestId("alternate-program-days");
  await alternateDays.locator("summary").click();
  const preview = alternateDays.getByRole("button", {
    name: /Day A — Squat/,
  });
  await preview.click();
  const start = page.getByRole("button", { name: "Start workout", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
}

async function openCurrentExerciseCard(page: Page) {
  const card = page.getByTestId("current-exercise-card");
  const toggle = card.getByTestId("exercise-swipe-surface");
  await waitForHydratedReactHandler(toggle);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return card;
}

async function skipCurrentSet(page: Page) {
  let card = await openCurrentExerciseCard(page);
  const currentEntryId = await card
    .getByTestId("current-set-entry")
    .getAttribute("id");
  expect(currentEntryId).not.toBeNull();
  const dialog = page.getByRole("dialog", { name: /^Skip set / });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    card = await openCurrentExerciseCard(page);
    const skip = card
      .getByTestId("current-set-secondary-actions")
      .getByRole("button", {
        name: "Skip set",
        exact: true,
      });
    await expect(skip).toBeEnabled();
    await waitForHydratedReactHandler(skip);
    try {
      await skip.click();
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      break;
    } catch (error) {
      if (await dialog.isVisible()) break;
      if (attempt === 1) throw error;
    }
  }
  await dialog.getByLabel("Reason").selectOption("time_limit_reached");
  await dialog.getByRole("button", { name: "Skip item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(
      (previousId) =>
        document.querySelector<HTMLElement>(
          '[data-testid="current-set-entry"]',
        )?.id ?? previousId,
      currentEntryId,
    ))
    .not.toBe(currentEntryId);
  card = await openCurrentExerciseCard(page);
  await expect(
    card
      .getByTestId("current-set-secondary-actions")
      .getByRole("button", { name: "Skip set", exact: true }),
  ).toBeEnabled();
}

async function discardWorkout(page: Page) {
  if (!/\/session\/[0-9a-f-]+(?:#.*)?$/.test(page.url())) return;
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await finish
    .getByRole("button", { name: "Discard workout", exact: true })
    .click();
  const confirmation = page.getByRole("dialog", { name: /^Discard .+\?$/ });
  await confirmation
    .getByRole("button", { name: "Confirm discard", exact: true })
    .click();
  await expect(page).toHaveURL(/\/today$/);
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    )
    .toBeLessThanOrEqual(1);
}

async function chooseFontSize(
  page: Page,
  name: RegExp,
  key: string,
  returnUrl = "/today",
) {
  await page.goto("/settings");
  const choice = page.getByRole("radio", { name });
  await waitForHydratedReactHandler(choice);
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await expect(
    page.getByText("Saved to your profile.", { exact: true }),
  ).toBeVisible();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.dataset.fontSize),
  ).toBe(key);
  await page.goto(returnUrl);
}

test("keeps confirmed equipment out of the common path while preserving current-set focus", async ({
  page,
}, testInfo) => {
  await signIn(page);
  await chooseFontSize(page, /^Default/, "default");
  await startDayA(page);

  const preparation = page.getByTestId("session-preparation-panel");
  const warmup = page.locator("#workout-warmup");
  const currentCard = page.getByTestId("current-exercise-card");
  const visibleEquipmentSetup = page.getByRole("region", {
    name: /Equipment setup for/,
  });
  await expect(preparation).toHaveCount(0);
  await expect(warmup).toHaveCount(0);
  await expect(currentCard).toBeVisible();
  await expect(currentCard.getByTestId("current-set-entry")).toBeVisible();
  await expect(visibleEquipmentSetup).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const weightField = currentCard.getByRole("textbox", { name: "Total load", exact: true });
  await expect(page.getByTestId("sticky-current-exercise")).toHaveText(
    await currentCard.getByRole("heading", { level: 2 }).first().innerText(),
  );
  await weightField.fill("115x");
  await expect(weightField).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("active-log-set")).toBeDisabled();
  await weightField.fill("");
  await weightField.pressSequentially("115.");
  await expect(weightField).toHaveValue("115.");
  await expect(page.getByTestId("active-log-set")).toBeDisabled();
  await expect(weightField).not.toHaveAttribute("aria-invalid", "true");
  await weightField.blur();
  await expect(weightField).toHaveAttribute("aria-invalid", "true");
  await expect(weightField).toHaveAccessibleDescription("Enter a load like 25 or 22.5.");
  await weightField.focus();
  await weightField.press("End");
  await weightField.pressSequentially("5");
  await expect(page.getByTestId("active-log-set")).toBeEnabled();
  // Fractional loads must remain readable between accessible 44px controls.
  const weightFieldBox = await weightField.boundingBox();
  expect(weightFieldBox?.width ?? 0).toBeGreaterThanOrEqual(100);
  await expect(weightField).toHaveValue("115.5");
  const defaultLog = page.getByTestId("active-log-set");
  const defaultLogBox = await defaultLog.boundingBox();
  expect(defaultLogBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(defaultLogBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalOverflow(page);
  await page.screenshot({
    path: resolve(
      "output/playwright/superset-prep",
      `${testInfo.project.name}-current-set-390-default.png`,
    ),
    fullPage: true,
  });

  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForEquipmentSelectionsToSettle(page);
  await expect(preparation).toHaveCount(0);
  await expect(currentCard).toBeVisible();
  await expect(visibleEquipmentSetup).toHaveCount(0);

  const activeWorkoutUrl = page.url();
  await chooseFontSize(
    page,
    /^Extra large/,
    "extra-large",
    activeWorkoutUrl,
  );
  await page.setViewportSize({ width: 320, height: 700 });
  await expect
    .poll(() => page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    ))
    .toBeCloseTo(23.2, 1);
  await expectNoHorizontalOverflow(page);
  await expect(preparation).toHaveCount(0);
  await expect(visibleEquipmentSetup).toHaveCount(0);

  const currentToggle = currentCard.getByTestId("exercise-swipe-surface");
  await currentToggle.click();
  await expect(currentToggle).toHaveAttribute("aria-expanded", "false");
  const showCurrent = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^Show / });
  const showCurrentBox = await showCurrent.boundingBox();
  expect(showCurrentBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(showCurrentBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await showCurrent.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#set-entry-/);
  const extraLargeLog = page.getByTestId("active-log-set");
  const extraLargeLogBox = await extraLargeLog.boundingBox();
  expect(extraLargeLogBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(extraLargeLogBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.screenshot({
    path: resolve(
      "output/playwright/superset-prep",
      `${testInfo.project.name}-current-set-320-xl.png`,
    ),
    fullPage: true,
  });

  await weightField.fill("");
  await weightField.pressSequentially("92,5");
  await expect(weightField).toHaveValue("92,5");
  await extraLargeLog.click();
  const workoutStatus = page.getByRole("complementary", {
    name: "Workout status",
  });
  await expect(currentCard).toBeVisible();
  const endRest = workoutStatus.getByRole("button", { name: "End rest", exact: true });
  // A cue claim or set acknowledgement may advance the stored revision between
  // rendering this button and handling its tap. Keep that race deterministic.
  await endRest.evaluate((button) => {
    button.addEventListener("click", () => {
      const key = "workout-tracker:rest-timer:v1";
      const raw = localStorage.getItem(key);
      if (!raw) throw new Error("Expected an active timer before End rest.");
      const timer = JSON.parse(raw);
      timer.revision += 1;
      localStorage.setItem(key, JSON.stringify(timer));
    }, { capture: true, once: true });
  });
  await endRest.click();
  await expect(workoutStatus.getByTestId("rest-cockpit")).toHaveCount(0, {
    timeout: 5_000,
  });
  const resumedCard = page.getByTestId("current-exercise-card");
  await openNativeDetails(resumedCard.getByTestId("active-exercise-details"));
  const completedSets = resumedCard.getByTestId("completed-sets");
  await expect(completedSets).toContainText("1 completed");
  await expect(completedSets).toContainText("Saved");
  await expect(completedSets).toContainText("92.5 lb");
  await expect(page.getByTestId("active-workout-sticky-summary")).toContainText(
    "1/13 planned",
  );
  await expect(preparation).toHaveCount(0);
  await expect(visibleEquipmentSetup).toHaveCount(0);

  await page.reload({ waitUntil: "networkidle" });
  await waitForEquipmentSelectionsToSettle(page);
  await expect(preparation).toHaveCount(0);
  await expect(visibleEquipmentSetup).toHaveCount(0);
  await expect(page.getByTestId("active-log-set")).toBeVisible();

  await discardWorkout(page);
});

async function expectReachableGroupSurface(
  page: Page,
  group: Locator,
  width: number,
) {
  await page.setViewportSize({ width, height: 700 });
  const mobileDetails = group.locator("details").first();
  if (!(await mobileDetails.evaluate((element) =>
    (element as HTMLDetailsElement).open
  ))) {
    await mobileDetails.locator(":scope > summary").click();
  }
  await group.scrollIntoViewIfNeeded();
  await group.evaluate((element) => {
    const stickySummary = document.querySelector(
      '[aria-label="Workout progress and upcoming work"]',
    )?.parentElement;
    const visibleTop = (stickySummary?.getBoundingClientRect().bottom ?? 0) + 8;
    const top = element.getBoundingClientRect().top;
    if (top < visibleTop) window.scrollBy(0, top - visibleTop);
  });
  await group.focus();
  await expect(group).toBeInViewport();
  await expect(group).toBeFocused();
  await expectNoHorizontalOverflow(page);
  const geometry = await group.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const links = Array.from(element.querySelectorAll("a"))
      .map((link) => {
        const linkBox = link.getBoundingClientRect();
        return {
          width: linkBox.width,
          height: linkBox.height,
          left: linkBox.left,
          right: linkBox.right,
        };
      })
      .filter((link) => link.width > 0 && link.height > 0);
    const navigation = document.querySelector("nav.fixed");
    const navigationRect = navigation?.getBoundingClientRect() ?? null;
    const navigationVisible =
      navigation != null &&
      getComputedStyle(navigation).display !== "none" &&
      (navigationRect?.height ?? 0) > 0;
    const status = document.querySelector('[aria-label="Workout status"]');
    const stickySummary = document.querySelector(
      '[aria-label="Workout progress and upcoming work"]',
    )?.parentElement;
    return {
      left: box.left,
      right: box.right,
      top: box.top,
      viewportWidth: window.innerWidth,
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      links,
      stickySummaryBottom:
        stickySummary?.getBoundingClientRect().bottom ?? null,
      statusBottom: status?.getBoundingClientRect().bottom ?? null,
      navigationTop: navigationVisible
        ? navigationRect?.top ?? window.innerHeight
        : window.innerHeight,
      navigationVisible,
    };
  });
  expect(geometry.left).toBeGreaterThanOrEqual(0);
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.rootFontSize).toBeCloseTo(23.2, 1);
  if (geometry.stickySummaryBottom != null) {
    expect(geometry.top).toBeGreaterThanOrEqual(
      geometry.stickySummaryBottom - 1,
    );
  }
  expect(geometry.links).toHaveLength(2);
  expect(geometry.navigationVisible).toBe(false);
  expect(
    geometry.links.every(
      (link) =>
        link.width >= 44 &&
        link.height >= 44 &&
        link.left >= 0 &&
        link.right <= geometry.viewportWidth + 1,
    ),
  ).toBe(true);
  if (geometry.statusBottom != null && geometry.navigationTop != null) {
    expect(geometry.statusBottom).toBeLessThanOrEqual(
      geometry.navigationTop + 1,
    );
  }
}

test("presents immutable superset order, truthful progress, and next-member equipment preparation", async ({
  browserName,
  page,
}) => {
  const browserErrors: string[] = [];
  const httpErrors: string[] = [];
  const nextRscPrefetches = observeNextRscPrefetches(page, browserName);
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    ) {
      browserErrors.push(message.text());
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      httpErrors.push(
        `${response.status()} ${response.request().method()} ${response.url()}`,
      );
    }
  });

  await signIn(page);
  await page.goto("/settings");
  await page.getByRole("radio", { name: /Extra large/ }).click();
  await expect(
    page.getByText("Saved to your profile.", { exact: true }),
  ).toBeVisible();
  await page.goto("/today");
  await startDayA(page);

  for (let index = 0; index < 9; index += 1) {
    await skipCurrentSet(page);
  }

  const group = page.getByTestId("active-workout-group");
  await expect(group).toContainText("Current exercise group");
  await expect(group).toContainText("Superset");
  await expect(group).toContainText(
    "Current member: 1 of 2 · Dumbbell Lateral Raise",
  );
  await expect(group).toContainText(
    "Up next in group: 2 of 2 · Pallof Press",
  );
  await expect(group.getByTestId("up-next-group-load-preview").first())
    .toContainText("Starting load: No weight entry for this exercise");
  await expect(group).toContainText("Round 1 of 2");
  await expect(group).toContainText("0 of 4 performed");
  await expect(group).toContainText(
    "No rest is planned after the current set.",
  );
  await expect(group).toContainText("Prepare for Pallof Press");
  await expect(group).toContainText("Preparation is guidance only");
  const mobileGroupDetails = group.locator("details").first();
  if (!(await mobileGroupDetails.evaluate((element) =>
    (element as HTMLDetailsElement).open
  ))) {
    await mobileGroupDetails.locator(":scope > summary").click();
  }
  await expect(mobileGroupDetails).toHaveAttribute("open", "");
  await expect(group.getByRole("link")).toHaveCount(2);
  await expect(
    group.getByRole("link", { name: /1\. Dumbbell Lateral Raise/ }),
  ).toHaveAttribute("aria-current", "step");

  const currentCard = page.getByTestId("current-exercise-card");
  const currentToggle = currentCard.getByTestId("exercise-swipe-surface");
  const laterMemberCard = page.locator('section[id^="exercise-"]').filter({
    has: page.getByRole("heading", {
      level: 2,
      name: "Pallof Press",
      exact: true,
    }),
  }).first();
  const laterMemberToggle = laterMemberCard.getByTestId("exercise-swipe-surface");
  const previousPerformance = currentCard.getByTestId("previous-comparable-set");
  await expect(previousPerformance).not.toHaveAttribute("open");
  await openNativeDetails(previousPerformance);
  await expect(previousPerformance).toHaveAttribute("open");
  await previousPerformance.locator("summary").click();
  await expect(currentCard.getByLabel("Part of a superset")).toHaveCount(1);
  await expect(currentToggle).toHaveAttribute("aria-expanded", "true");
  await expect(laterMemberToggle).toHaveAttribute("aria-expanded", "true");

  for (const width of [320, 375, 390, 440]) {
    await expectReachableGroupSurface(page, group, width);
    await expect(currentToggle).toHaveAttribute("aria-expanded", "true");
    await expect(laterMemberToggle).toHaveAttribute("aria-expanded", "true");
  }

  await laterMemberToggle.click();
  await expect(laterMemberToggle).toHaveAttribute("aria-expanded", "false");
  await laterMemberToggle.focus();
  await page.keyboard.press("Enter");
  await expect(laterMemberToggle).toHaveAttribute("aria-expanded", "true");
  await expect(laterMemberCard).toContainText(
    "Reach this set in the workout flow",
  );
  await expect(laterMemberCard.getByTestId("upcoming-set-load-preview"))
    .toContainText("Starting load: No weight entry for this exercise");
  await expect(
    laterMemberCard.getByRole("button", { name: "Log set", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByTestId("active-log-set"),
  ).toBeVisible();

  const firstMember = mobileGroupDetails.getByRole("link", {
    name: /1\. Dumbbell Lateral Raise/,
  });
  const secondMember = mobileGroupDetails.getByRole("link", {
    name: /2\. Pallof Press/,
  });
  const groupAccess = mobileGroupDetails.locator(":scope > summary");
  await groupAccess.click();
  await expect(mobileGroupDetails).not.toHaveAttribute("open", "");
  await groupAccess.focus();
  await expect(groupAccess).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(mobileGroupDetails).toHaveAttribute("open", "");
  await firstMember.focus();
  await expect(firstMember).toBeFocused();
  await secondMember.focus();
  await expect(secondMember).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#exercise-/);

  await page.reload({ waitUntil: "domcontentloaded" });
  const restoredGroup = page.getByTestId("active-workout-group");
  await expect(restoredGroup).toContainText(
    "Current member: 1 of 2 · Dumbbell Lateral Raise",
  );
  await expect(restoredGroup).toContainText(
    "Up next in group: 2 of 2 · Pallof Press",
  );
  await expect(
    page.getByRole("region", { name: "Workout progress and upcoming work" }),
  ).toContainText("9 skipped");
  await expect(
    page.getByRole("button", { name: "Open unsaved workout changes" }),
  ).toHaveCount(0);
  await expect(restoredGroup).toContainText("Prepare for Pallof Press");
  await expectNoHorizontalOverflow(page);

  await expect(currentCard.getByRole("heading", { level: 2 })).toHaveText(
    "Dumbbell Lateral Raise",
  );
  await expect(currentToggle).toHaveAttribute("aria-expanded", "true");
  await currentToggle.click();
  await expect(currentToggle).toHaveAttribute("aria-expanded", "false");
  const showCurrent = page
    .getByRole("complementary", { name: "Workout status" })
    .locator("button")
    .first();
  await expect(showCurrent).toHaveAccessibleName(
    "Show Dumbbell Lateral Raise, Set 1",
  );
  await showCurrent.click();
  await expect(currentToggle).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL(/#set-entry-/);
  const currentActionUrl = page.url();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(currentActionUrl);
  await expect(currentCard.getByRole("heading", { level: 2 })).toHaveText(
    "Dumbbell Lateral Raise",
  );
  await expect(
    currentCard
      .getByTestId("current-set-secondary-actions")
      .getByRole("button", { name: "Skip set", exact: true }),
  ).toBeVisible();
  const currentEntryId = await currentCard
    .getByTestId("current-set-entry")
    .getAttribute("id");
  const currentOccurrenceId = currentEntryId?.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  )?.[0];
  expect(currentOccurrenceId).toBeTruthy();
  await page.context().setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await currentCard
    .getByRole("button", { name: "Skip set", exact: true })
    .click();
  const groupSkip = page.getByRole("dialog", { name: /^Skip set / });
  await groupSkip.getByLabel("Reason").selectOption("time_limit_reached");
  await groupSkip
    .getByRole("button", { name: "Skip item", exact: true })
    .click();
  await expect(groupSkip).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Open unsaved workout changes" }),
  ).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem(
      "workout-tracker:occurrence-mutation-outbox:v1",
    );
    const entries = raw == null ? [] : JSON.parse(raw).entries ?? [];
    return entries.map((entry: {
      occurrenceId?: unknown;
      operation?: unknown;
      reason?: unknown;
      label?: unknown;
      status?: unknown;
    }) => ({
      occurrenceId: entry.occurrenceId,
      operation: entry.operation,
      reason: entry.reason,
      label: entry.label,
      status: entry.status,
    }));
  })).toEqual([{
    occurrenceId: currentOccurrenceId,
    operation: "skip",
    reason: "time_limit_reached",
    label: "Working set",
    status: "queued",
  }]);
  await expect(currentCard.getByRole("heading", { level: 2 })).toHaveText(
    "Dumbbell Lateral Raise",
  );
  await expect(currentCard).toContainText("Skip · Unsaved");
  await expect(currentCard).toContainText(
    "will advance when this change finishes saving",
  );
  await expect(restoredGroup).toContainText(
    "Current member: 1 of 2 · Dumbbell Lateral Raise",
  );
  const pendingGuidance = page.getByRole("region", {
    name: "Workout progress and upcoming work",
  });
  await expect(pendingGuidance).toContainText("9 skipped");
  await expect(pendingGuidance).not.toContainText("Now:");
  await expect(page.getByTestId("active-workout-primary")).toHaveAttribute(
    "aria-label",
    /Dumbbell Lateral Raise, Set 1/i,
  );
  // Do not reload while WebKit is still consuming this skip. Chromium may
  // cancel the response tail after React has handled the result. Check that
  // exact request, then verify the saved member and count after reloading.
  const reconnect = async () => {
    await page.context().setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
  };
  const settled = new Set<Request>();
  const onSettled = (request: Request) => {
    if (request.method() === "POST") settled.add(request);
  };
  page.on("requestfinished", onSettled);
  page.on("requestfailed", onSettled);
  try {
    const [skipResponse] = await Promise.all([
      page.waitForResponse((response) => {
        const request = response.request();
        const body = request.postData() ?? "";
        return (
          request.method() === "POST" &&
          !!request.headers()["next-action"] &&
          new URL(request.url()).pathname === new URL(currentActionUrl).pathname &&
          body.includes(`"occurrenceId":"${currentOccurrenceId}"`) &&
          body.includes('"operation":"skip"')
        );
      }, { timeout: 30_000 }),
      reconnect(),
    ]);
    expect(skipResponse.status()).toBe(200);
    const skipRequest = skipResponse.request();
    await expect.poll(() => settled.has(skipRequest)).toBe(true);
    const failure = skipRequest.failure();
    if (failure) {
      expect(browserName).toBe("chromium");
      expect(failure.errorText).toBe("net::ERR_ABORTED");
    }
  } finally {
    page.off("requestfinished", onSettled);
    page.off("requestfailed", onSettled);
  }
  await expect(currentCard.getByRole("heading", { level: 2 })).toHaveText(
    "Pallof Press",
  );
  await expect(currentCard.getByTestId("exercise-swipe-surface")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement?.closest(
            '[data-testid="current-exercise-card"]',
          ) != null,
      ),
    )
    .toBe(true);
  await expect(restoredGroup).toBeVisible();
  await expect(page.getByRole("button", { name: "Current set", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(restoredGroup).toContainText(
    "Current member: 2 of 2 · Pallof Press",
  );
  const advancedGuidance = page.getByRole("region", {
    name: "Workout progress and upcoming work",
  });
  await expect(advancedGuidance).not.toContainText("Now:");
  await expect(page.getByTestId("active-workout-primary")).toHaveAttribute(
    "aria-label",
    /Pallof Press, Set 1/i,
  );
  await expect(advancedGuidance).not.toContainText("Next:");
  await expect(currentCard.getByText("Next", { exact: true })).toBeVisible();
  await expect(currentCard).toContainText(
    "Dumbbell Lateral Raise · set 2",
  );
  await expect(
    page.getByRole("button", { name: "Open unsaved workout changes" }),
  ).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(currentCard.getByRole("heading", { level: 2 })).toHaveText(
    "Pallof Press",
  );
  await expect(restoredGroup).toContainText(
    "Current member: 2 of 2 · Pallof Press",
  );
  await expect(advancedGuidance).toContainText("10 skipped");
  await expect(
    page.getByRole("button", { name: "Open unsaved workout changes" }),
  ).toHaveCount(0);

  const firstGroupMember = restoredGroup.getByRole("link", { name: /1\. Dumbbell Lateral Raise/ });
  await expect(firstGroupMember).toBeVisible();
  const firstMemberTarget = await firstGroupMember.getAttribute("href");
  expect(firstMemberTarget).toMatch(/^#exercise-/);
  await firstGroupMember.click();
  await expect(page.locator(firstMemberTarget!)).toBeVisible();
  await expect(page.locator(firstMemberTarget!).getByTestId("exercise-swipe-surface")).toHaveAttribute("aria-expanded", "true");

  await discardWorkout(page);
  await nextRscPrefetches.settle();
  expect(
    browserErrors.filter(
      (message) =>
        message !== "NEXT_REDIRECT" &&
        !isCorrelatedWebKitRscPrefetchCancellation(
          message,
          browserName,
          nextRscPrefetches.observedUrls,
        ),
    ),
  ).toEqual([]);
  expect(
    httpErrors.filter(
      (failure) => !/^404 GET http:\/\/[^/]+\/api\/program\/draft$/.test(failure),
    ),
  ).toEqual([]);
});
