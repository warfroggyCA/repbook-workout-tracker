import { expect, test, type Locator } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  installNextDevelopmentRefreshControl,
  openNativeDetails,
  waitForEquipmentSelectionsToSettle,
  waitForHydratedReactChangeHandler,
  waitForHydratedReactHandler,
  waitForHydratedFormSubmit,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";

const isCI = Boolean(process.env.CI);
let workoutMayBeActive = false;

/**
 * Intentionally coupled to the pinned React 19.2.4 DOM internals: React assigns
 * __reactProps$ during host hydration. A React upgrade should fail here clearly.
 */
async function waitForReactHandler(locator: Locator) {
  await expect
    .poll(
      async () => {
        if ((await locator.count()) !== 1) return false;
        return locator.evaluate((element) => {
          const propsKey = Object.getOwnPropertyNames(element).find((name) =>
            name.startsWith("__reactProps$")
          );
          if (!propsKey) return false;
          const props = (element as unknown as Record<string, unknown>)[propsKey];
          return (
            typeof props === "object" &&
            props !== null &&
            typeof (props as { onClick?: unknown }).onClick === "function"
          );
        });
      },
      { timeout: isCI ? 30_000 : 10_000 }
    )
    .toBe(true);
}

async function expectMinimumWorkoutTouchTargets(scope: Locator) {
  const undersized = await scope
    .locator("button:visible, input:visible, textarea:visible")
    .evaluateAll((elements) =>
      elements
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            label:
              element.getAttribute("aria-label") ??
              element.textContent?.trim() ??
              element.getAttribute("name") ??
              element.tagName,
            width: rect.width,
            height: rect.height,
          };
        })
        .filter((target) => target.width < 44 || target.height < 44)
    );
  expect(undersized).toEqual([]);
}

function workoutExerciseCards(page: import("@playwright/test").Page) {
  return page.locator('section[id^="exercise-"]');
}

async function expectRestCockpit(page: import("@playwright/test").Page) {
  const status = page.getByRole("complementary", { name: "Workout status" });
  await expect(status.getByTestId("rest-cockpit")).toBeVisible();
  return status;
}

async function dismissRestCockpit(page: import("@playwright/test").Page) {
  const status = await expectRestCockpit(page);
  const rest = status.getByTestId("rest-cockpit");
  const end = rest.getByRole("button", {
    name: "End rest",
    exact: true,
  });
  if (await end.isVisible()) await end.click();
  await expect(rest).toHaveCount(0, { timeout: 5_000 });
}

async function signIn(
  page: import("@playwright/test").Page,
  email = "owner@example.com",
  expectedLanding: RegExp = /\/today$/
) {
  const signInResponse = await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await page
    .getByPlaceholder("allowlisted email")
    .fill(email);
  const devLogin = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(devLogin);
  await devLogin.click();
  await expect(page).toHaveURL(expectedLanding);
  await page.waitForLoadState("networkidle");
  return signInResponse;
}

async function confirmActiveWorkoutDiscard(
  page: import("@playwright/test").Page
) {
  const discard = page.getByRole("button", {
    name: "Discard workout",
    exact: true,
  });
  await waitForReactHandler(discard);
  await discard.click();
  const confirmation = page.getByRole("dialog", { name: /Discard .*\?$/ });
  await expect(confirmation).toContainText(
    "you cannot resume it"
  );
  await confirmation
    .getByRole("button", {
      name: /^(?:Confirm discard|Discard current device copies & abandon)$/,
    })
    .click();
}

async function signInAndStartWorkout(page: import("@playwright/test").Page) {
  const signInResponse = await signIn(page);
  workoutMayBeActive = true;
  const resumeWorkout = page.getByRole("button", {
    name: "Resume workout",
    exact: true,
  });
  const startWorkout = page.getByRole("button", {
    name: "Train as planned",
    exact: true,
  });
  await expect
    .poll(
      async () => {
        if ((await resumeWorkout.count()) > 0) return "resume";
        if ((await startWorkout.count()) > 0) return "start";
        return "loading";
      },
      { timeout: 30_000 }
    )
    .toMatch(/^(resume|start)$/);
  // This suite shares one database and the afterEach cleanup only runs in CI,
  // so an earlier journey may still hold the single active workout. Only one
  // unarchived active workout may exist, and Today then offers Resume instead
  // of Train as planned; discard it so this journey starts from a known state.
  if ((await resumeWorkout.count()) > 0) {
    await waitForReactHandler(resumeWorkout);
    await resumeWorkout.click();
    await expect(page).toHaveURL(/\/session\/[0-9a-f-]+(?:#.*)?$/);
    await page
      .getByRole("complementary", { name: "Workout status" })
      .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
      .click();
    await confirmActiveWorkoutDiscard(page);
    await expect(page).toHaveURL(/\/today$/);
  }
  await waitForReactHandler(startWorkout);
  await startWorkout.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
  return signInResponse;
}

async function abandonActiveWorkout(
  page: import("@playwright/test").Page,
  context: import("@playwright/test").BrowserContext
) {
  await context.setOffline(false);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await context.clearCookies();
  await signIn(page);

  await page.evaluate(() => {
    localStorage.removeItem("workout-tracker:workout-set-outbox:v1");
    window.dispatchEvent(new Event("workout-set-outbox-change"));
  });
  await page.reload();

  const resumeWorkout = page.getByRole("button", {
    name: "Resume workout",
    exact: true,
  });
  const startWorkout = page.getByRole("button", {
    name: "Train as planned",
    exact: true,
  });
  await expect
    .poll(
      async () => {
        if ((await resumeWorkout.count()) > 0) return "resume";
        if ((await startWorkout.count()) > 0) return "start";
        return "loading";
      },
      { timeout: 30_000 }
    )
    .toMatch(/^(resume|start)$/);
  if ((await resumeWorkout.count()) === 0) return;

  await waitForReactHandler(resumeWorkout);
  await resumeWorkout.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+(?:#.*)?$/);
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await confirmActiveWorkoutDiscard(page);
  await expect(page).toHaveURL(/\/today$/);
}

test.beforeEach(() => {
  workoutMayBeActive = false;
});

test.afterEach(async ({ page, context }) => {
  if (!isCI || !workoutMayBeActive) return;
  await abandonActiveWorkout(page, context);
});

async function verifyDecisiveToday({
  page,
}: {
  page: import("@playwright/test").Page;
}) {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page);
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();

  await page.goto("/today");
  const decision = page.getByTestId("today-decision");
  const trainAsPlanned = page.getByRole("button", {
    name: "Train as planned",
    exact: true,
  });
  const decisionStatus = decision.locator(
    '[aria-label^="Program decision status"]'
  );
  const todayInsight = decision.getByTestId("athlete-insight-today");
  const alternateDays = page.getByTestId("alternate-program-days");
  const alternateSummary = alternateDays.locator("summary");
  const dayC = page.getByRole("button", { name: /Day C — Bench/ });
  const responsiveViewports = [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ] as const;

  await expect(
    page.getByRole("heading", { name: "Day B — Hinge", exact: true })
  ).toBeVisible();
  const programLabel = page.getByTestId("today-program-label");
  await expect(programLabel).toBeVisible();
  await expect(programLabel).not.toHaveText("");
  await expect(decision.getByText(/Why this day:/)).toHaveCount(0);
  await expect(trainAsPlanned).toBeVisible();
  const hasAmbientDecision = (await todayInsight.count()) > 0;
  const hasPendingDecision =
    hasAmbientDecision || (await decisionStatus.count()) > 0;
  if (hasAmbientDecision) {
    await expect(todayInsight).toHaveCount(1);
    await expect(todayInsight).toContainText("ready to review");
    await expect(
      todayInsight.getByRole("link", { name: /Review (decision|hold)/ }),
    ).toBeVisible();
    await expect(
      todayInsight.getByText("How calculated", { exact: true }),
    ).toBeVisible();
  } else if (hasPendingDecision) {
    await expect(decisionStatus).toBeVisible();
    await expect(decisionStatus).toContainText(/Program changes? pending/);
  } else {
    await expect(
      decision.getByText("No Program changes pending", { exact: true }),
    ).toHaveCount(0);
  }
  await expect(page.getByText("Adapt today", { exact: true })).toHaveCount(0);
  await expect(alternateDays).not.toHaveAttribute("open", "");
  await expect(alternateSummary).toBeVisible();
  await expect(dayC).toBeHidden();

  const firstViewport = await decision.evaluate((element) => {
    const primary = element.querySelector("form button");
    const program = element.querySelector(
      '[data-testid="today-program-label"]'
    );
    const bottomNavigation = document.querySelector("nav.fixed");
    if (!primary || !program || !bottomNavigation) return null;
    const primaryRect = primary.getBoundingClientRect();
    const programRect = program.getBoundingClientRect();
    const navigationRect = bottomNavigation.getBoundingClientRect();
    return {
      primaryBottom: Math.round(primaryRect.bottom),
      navigationTop: Math.round(navigationRect.top),
      primaryClipped: primary.scrollWidth > primary.clientWidth + 1,
      programClipped:
        program.scrollWidth > program.clientWidth + 1 ||
        programRect.right > document.documentElement.clientWidth + 1,
      pageOverflow:
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth + 1,
      programPrecedesDecision:
        Boolean(
          program.compareDocumentPosition(primary) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ),
    };
  });
  expect(firstViewport).not.toBeNull();
  expect(firstViewport?.primaryBottom).toBeLessThanOrEqual(
    firstViewport?.navigationTop ?? 0
  );
  expect(firstViewport?.primaryClipped).toBe(false);
  expect(firstViewport?.programClipped).toBe(false);
  expect(firstViewport?.pageOverflow).toBe(false);
  expect(firstViewport?.programPrecedesDecision).toBe(true);

  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);
    const responsiveDecision = await decision.evaluate((element) => {
      const primary = element.querySelector("form button");
      if (!primary) return null;
      const primaryRect = primary.getBoundingClientRect();
      return {
        previewTop: element.querySelector('[data-testid="planned-exercise-preview"]')?.getBoundingClientRect().top,
        primaryBottom: primaryRect.bottom,
        primaryClipped: primary.scrollWidth > primary.clientWidth + 1,
      };
    });
    expect(responsiveDecision).not.toBeNull();
    expect(responsiveDecision?.previewTop).toBeGreaterThanOrEqual(
      responsiveDecision!.primaryBottom,
    );
    expect(responsiveDecision?.primaryBottom).toBeLessThanOrEqual(
      viewport.height
    );
    expect(responsiveDecision?.primaryClipped).toBe(false);
  }
  await page.setViewportSize({ width: 320, height: 700 });

  await trainAsPlanned.focus();
  await expect(trainAsPlanned).toBeFocused();
  await trainAsPlanned.press("Tab");
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label") ??
        document.activeElement?.textContent?.trim() ??
        ""
      )
    )
    .toMatch(
      hasPendingDecision
        ? /^(Review decision|Review hold|Program decision status|Workout options|Preview planned exercises)/
        : /^(Workout options|Preview planned exercises)/,
    );
  await alternateSummary.focus();
  await expect(alternateSummary).toBeFocused();
  await alternateSummary.press("Enter");
  await expect(alternateDays).toHaveAttribute("open", "");
  await expect(dayC).toBeVisible();

  const addTraining = page.getByRole("button", {
    name: "Add training",
    exact: true,
  });
  await expect(addTraining).toBeVisible();
  await addTraining.click();
  const addTrainingDialog = page.getByRole("dialog", { name: "Add training" });
  await expect(
    addTrainingDialog.getByText("Record activity", { exact: true }),
  ).toBeVisible();
  await expect(
    addTrainingDialog.getByText("Record past workout", { exact: true }),
  ).toBeVisible();
  await expect(
    addTrainingDialog.getByText("Add training note", { exact: true }),
  ).toBeVisible();
  await expect(page.getByPlaceholder(/e\.g\. "Bench 135/)).toBeHidden();
  await addTrainingDialog.locator("details > summary").click();
  await expect(page.getByPlaceholder(/e\.g\. "Bench 135/)).toBeVisible();
  await addTrainingDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Recent training", exact: true }),
  ).toHaveCount(0);

  workoutMayBeActive = true;
  await trainAsPlanned.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await expect(
    page.getByRole("heading", { name: "Day B — Hinge", exact: true })
  ).toBeVisible();
  await waitForEquipmentSelectionsToSettle(page);

  await page.goto("/today");
  await expect(
    page.getByRole("heading", { name: "Day B — Hinge", exact: true })
  ).toBeVisible();
  const resume = page.getByRole("button", {
    name: "Resume workout",
    exact: true,
  });
  const activeDecision = page.getByTestId("today-decision");
  await expect(resume).toBeVisible();
  await expect(activeDecision).toContainText(
    "Your saved sets and notes are kept.",
  );
  await expect(page.getByTestId("alternate-program-days")).toHaveCount(0);
  await expect(page.getByText("Adapt today", { exact: true })).toHaveCount(0);
  await expect(activeDecision.getByTestId("resume-up-next")).toBeVisible();

  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);
    const responsiveActiveDecision = await activeDecision.evaluate((element) => {
      const primary = element.querySelector('[data-slot="button"]');
      const next = element.querySelector('[data-testid="resume-up-next"]');
      const status = element.querySelector(
        '[aria-label^="Program decision status"], [data-testid="athlete-insight-today"]'
      );
      const bottomNavigation = document.querySelector("nav.fixed");
      if (!primary) return null;
      const primaryRect = primary.getBoundingClientRect();
      const statusRect = status?.getBoundingClientRect() ?? null;
      return {
        upNextTop: next?.getBoundingClientRect().top,
        primaryBottom: primaryRect.bottom,
        statusBottom: statusRect?.bottom ?? null,
        navigationTop:
          bottomNavigation?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY,
        primaryClipped: primary.scrollWidth > primary.clientWidth + 1,
        statusClipped:
          status == null ? null : status.scrollWidth > status.clientWidth + 1,
      };
    });
    expect(responsiveActiveDecision).not.toBeNull();
    expect(responsiveActiveDecision?.upNextTop).toBeGreaterThanOrEqual(
      responsiveActiveDecision!.primaryBottom,
    );
    expect(responsiveActiveDecision?.primaryBottom).toBeLessThanOrEqual(
      viewport.height
    );
    if (hasPendingDecision) {
      expect(responsiveActiveDecision?.statusBottom).not.toBeNull();
      expect(responsiveActiveDecision?.statusBottom).toBeLessThanOrEqual(
        viewport.height,
      );
    } else {
      expect(responsiveActiveDecision?.statusBottom).toBeNull();
    }
    if (viewport.width <= 390) {
      expect(responsiveActiveDecision?.primaryBottom).toBeLessThanOrEqual(
        responsiveActiveDecision?.navigationTop ?? 0
      );
      if (hasPendingDecision) {
        expect(responsiveActiveDecision?.statusBottom).toBeLessThanOrEqual(
          responsiveActiveDecision?.navigationTop ?? 0,
        );
      }
    }
    expect(responsiveActiveDecision?.primaryClipped).toBe(false);
    expect(responsiveActiveDecision?.statusClipped).toBe(
      hasPendingDecision ? false : null,
    );
  }
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => {
    localStorage.setItem(
      "workout-tracker:workout-set-outbox:v1",
      JSON.stringify({
        version: 1,
        entries: [{ privateValue: "must-stay-private" }],
      })
    );
    window.dispatchEvent(new Event("workout-set-outbox-change"));
  });
  await page.getByRole("button", { name: "Discard this workout", exact: true }).click();
  const discardDialog = page.getByRole("dialog", { name: /Discard Day B — Hinge/ });
  await expect(discardDialog).toContainText(
    "Saved sets stay in History",
  );
  // An unreadable copy cannot be attributed to this workout. Exiting remains
  // reachable, the dialog never renders its raw private value, and abandoning
  // this workout must leave the unscopable copy byte-for-byte intact.
  await expect(discardDialog).toContainText(
    "1 unreadable set copy may belong to this or another workout.",
  );
  await expect(
    discardDialog.getByRole("button", {
      name: "Confirm discard",
      exact: true,
    })
  ).toBeEnabled();
  await expect(discardDialog).not.toContainText("must-stay-private");
  const unreadableCopyBeforeDiscard = await page.evaluate(() =>
    localStorage.getItem("workout-tracker:workout-set-outbox:v1")
  );
  await discardDialog
    .getByRole("button", { name: "Confirm discard", exact: true })
    .click();
  await expect(page).toHaveURL(/\/today$/);
  expect(await page.evaluate(() =>
    localStorage.getItem("workout-tracker:workout-set-outbox:v1")
  )).toBe(unreadableCopyBeforeDiscard);
  workoutMayBeActive = false;
  await page.evaluate(() => {
    localStorage.removeItem("workout-tracker:workout-set-outbox:v1");
    window.dispatchEvent(new Event("workout-set-outbox-change"));
  });

  const reopenedAlternates = page.getByTestId("alternate-program-days");
  await reopenedAlternates.locator("summary").click();
  const reopenedDayC = page.getByRole("button", { name: /Day C — Bench/ });
  await expect(reopenedDayC).toBeVisible();
  workoutMayBeActive = true;
  await reopenedDayC.click();
  const startReopenedDayC = page.getByRole("button", {
    name: "Start workout",
    exact: true,
  });
  await waitForHydratedServerAction(startReopenedDayC);
  await startReopenedDayC.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await expect(
    page.getByRole("heading", { name: "Day C — Bench", exact: true })
  ).toBeVisible();
  const finishReopenedWorkout = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    });
  await waitForReactHandler(finishReopenedWorkout);
  await finishReopenedWorkout.click();
  await confirmActiveWorkoutDiscard(page);
  await expect(page).toHaveURL(/\/today$/);
  workoutMayBeActive = false;

  await page.goto("/settings");
  const defaultSize = page.getByRole("radio", { name: /Default 115%/ });
  await waitForReactHandler(defaultSize);
  await defaultSize.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("default");
  expect(browserErrors).toEqual([]);
}

async function verifyNoHistoryToday({
  page,
}: {
  page: import("@playwright/test").Page;
}) {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "today-empty.e2e@example.com");

  const decision = page.getByTestId("today-decision");
  await expect(
    page.getByRole("heading", {
      name: "Day One — Foundation",
      exact: true,
    })
  ).toBeVisible();
  await expect(page.getByTestId("today-program-label")).toBeVisible();
  await expect(decision.getByText(/Why this day:/)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Train as planned", exact: true })
  ).toBeVisible();
  await expect(decision).not.toContainText("No Program changes pending");
  await expect(page.getByText("Adapt today", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("alternate-program-days")).toHaveCount(0);

  await expect(
    page.getByRole("button", { name: "Add training", exact: true }),
  ).toBeVisible();
  await expect(page.getByPlaceholder(/e\.g\. "Bench 135/)).toBeHidden();
  await expect(
    page.getByRole("heading", {
      name: "No completed workouts yet",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1
      )
    )
    .toBe(true);
  expect(browserErrors).toEqual([]);
}

async function verifyReviewAndDecisions({
  page,
}: {
  page: import("@playwright/test").Page;
}) {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, "review-decisions.e2e@example.com");
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        preference: document.documentElement.dataset.fontSize,
        rootSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      }))
    )
    .toEqual({ preference: "extra-large", rootSize: expect.closeTo(23.2, 2) });

  await page.goto("/today");
  const todayInsight = page.getByTestId("athlete-insight-today");
  await expect(todayInsight).toHaveCount(1);
  await expect(todayInsight).toContainText("ready to review");
  await expect(todayInsight).toContainText(
    /Program is unchanged|nothing changes without your approval/,
  );
  const decisionLink = todayInsight.getByRole("link", {
    name: /Review (decision|hold)/,
  });
  await expect(decisionLink).toHaveAttribute(
    "href",
    /\/coach#recommendation-/,
  );
  await decisionLink.focus();
  await expect(decisionLink).toBeFocused();
  await decisionLink.press("Enter");
  await expect(page).toHaveURL(/\/coach#recommendation-/);
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true })
  ).toBeVisible();
  const activeReviewLink = page
    .locator("nav.fixed")
    .getByRole("link", { name: "Coach", exact: true });
  await expect(activeReviewLink).toBeVisible();
  await expect(activeReviewLink).toHaveAttribute("aria-current", "page");

  const pendingRegion = page.getByRole("region", {
    name: "Proposed changes",
  });
  const decisionHistoryDisclosure = page.getByText(
    "Past decisions and details",
    { exact: true },
  );
  const coachingToolsDisclosure = page.getByText("Coaching tools", {
    exact: true,
  });
  const decisionHistoryDetails = decisionHistoryDisclosure.locator(
    "xpath=ancestor::details[1]",
  );
  const coachingToolsDetails = coachingToolsDisclosure.locator(
    "xpath=ancestor::details[1]",
  );
  await expect(decisionHistoryDisclosure).toBeVisible();
  await expect(coachingToolsDisclosure).toBeVisible();
  expect(await page.evaluate(() => {
    const pending = document.querySelector(
      '[data-coach-proposals]',
    );
    const disclosures = [...document.querySelectorAll("main > details")];
    return Boolean(
      pending &&
        disclosures.length === 2 &&
        pending.compareDocumentPosition(disclosures[0]) &
          Node.DOCUMENT_POSITION_FOLLOWING &&
        disclosures[0].compareDocumentPosition(disclosures[1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    );
  })).toBe(true);
  await expect(pendingRegion.locator("[id^=recommendation-]")).toHaveCount(2);
  await expect(
    pendingRegion.getByText("Decision required", { exact: true })
  ).toHaveCount(1);
  await expect(
    pendingRegion.getByText("Automatic status", { exact: true })
  ).toHaveCount(1);
  const calculationDisclosures = pendingRegion.getByText("How calculated", {
    exact: true,
  });
  await expect(calculationDisclosures).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) {
    await calculationDisclosures.nth(index).click();
  }
  await expect(
    pendingRegion.getByRole("region", { name: "Observed basis", exact: true })
  ).toHaveCount(2);
  await expect(
    pendingRegion.locator("dt").filter({ hasText: "Confidence" })
  ).toHaveCount(2);
  await expect(pendingRegion.getByText("Not scored", { exact: true })).toHaveCount(2);
  await expect(pendingRegion.getByText("Linked completed workouts")).toHaveCount(2);
  const benchHold = pendingRegion
    .locator("section")
    .filter({ hasText: "Barbell Bench Press" })
    .first();
  await expect(benchHold.getByText("Load held", { exact: true })).toBeVisible();
  await expect(
    benchHold.getByText(
      "A workout with no pain entry doesn't shorten that time.",
      { exact: false }
    )
  ).toBeVisible();
  await expect(
    benchHold.getByRole("button", { name: "Dismiss notice", exact: true })
  ).toBeVisible();
  await expect(
    benchHold.getByRole("button", { name: "Approve", exact: true })
  ).toHaveCount(0);
  await expect(
    benchHold.getByRole("button", { name: "Reject", exact: true })
  ).toHaveCount(0);
  const squatDecisionEvidence = pendingRegion
    .locator("section")
    .filter({ hasText: "Barbell Back Squat" })
    .first();
  for (const [label, value] of [
    ["Linked completed workouts", "2"],
    ["Linked working sets", "6"],
    ["Clean completed workouts", "2"],
    ["Previous target", "105 lb"],
    ["Suggested target", "110 lb"],
  ] as const) {
    const evidenceTerm = squatDecisionEvidence
      .locator("dt")
      .filter({ hasText: label });
    await expect(evidenceTerm).toBeVisible();
    await expect(
      evidenceTerm.locator("xpath=following-sibling::dd[1]")
    ).toHaveText(value);
  }
  await expect(
    squatDecisionEvidence.getByRole("status", { name: "Adjusted load" })
  ).toHaveText("110");

  await openNativeDetails(decisionHistoryDetails);
  const recentRegion = page.getByRole("region", { name: "Recent decisions" });
  await expect(recentRegion.getByText("Accepted", { exact: true })).toHaveCount(2);
  await expect(recentRegion.getByText("Rejected", { exact: true })).toHaveCount(1);
  await expect(recentRegion.getByText("Expired", { exact: true })).toHaveCount(1);
  await expect(recentRegion.getByText("Undone", { exact: true })).toHaveCount(1);

  const outcomesRegion = page.getByRole("region", {
    name: "Outcomes ready to assess",
  });
  await expect(
    outcomesRegion.getByText("Ready to assess", { exact: true })
  ).toHaveCount(2);
  const squatOutcome = outcomesRegion.locator("li").filter({
    hasText: "Barbell Back Squat",
  });
  await expect(squatOutcome).toContainText("2 workouts · 6 sets");
  await expect(squatOutcome).toContainText("6/6 met");
  const benchOutcome = outcomesRegion.locator("li").filter({
    hasText: "Barbell Bench Press",
  });
  await expect(benchOutcome).toContainText("Not recorded");
  await expect(benchOutcome).toContainText(
    "Some results or effort ratings are missing. There is not enough information to tell whether the change helped."
  );
  await expect(benchOutcome).toContainText("1 positive report · max 4/10");

  await openNativeDetails(coachingToolsDetails);
  const liveCoachContext = page.getByRole("region", {
    name: "Live Coach stays with the workout",
  });
  await expect(liveCoachContext.getByRole("link", { name: "Go to Today" })).toBeVisible();
  const historyLink = liveCoachContext.getByRole("link", {
    name: "Review completed workouts",
  });
  await expect(historyLink).toHaveAttribute("href", "/history");
  await waitForReactHandler(historyLink);
  await historyLink.click();
  await expect(page).toHaveURL(/\/history$/);
  await page.goto("/coach");
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true })
  ).toBeVisible();
  await openNativeDetails(decisionHistoryDetails);

  const latestOutcomeLink = benchOutcome.getByRole("link").first();
  await waitForReactHandler(latestOutcomeLink);
  const outcomeId = await benchOutcome.getAttribute("id");
  expect(outcomeId).toMatch(/^recommendation-[0-9a-f-]{36}$/);
  const latestHref = await latestOutcomeLink.getAttribute("href");
  expect(latestHref).toMatch(/^\/history\/[0-9a-f-]{36}\?/);
  const detailUrl = new URL(latestHref!, page.url());
  expect(detailUrl.searchParams.get("returnTo")).toBe("review");
  expect(detailUrl.searchParams.get("range")).toBe("12w");
  expect("recommendation-" + detailUrl.searchParams.get("recommendationId")).toBe(outcomeId);
  await latestOutcomeLink.click();
  await expect(page).toHaveURL(detailUrl.href);
  await expect(
    page.getByRole("heading", {
      name: "Workout Coach conversation",
      exact: true,
    })
  ).toBeVisible();
  await expect(
    page.getByText("Shoulder felt tight after the final bench set.", {
      exact: true,
    })
  ).toBeVisible();
  const backToReview = page.getByRole("button", { name: "Back to review", exact: true });
  await expect(backToReview).toHaveAttribute("href", "/coach#" + outcomeId);
  await backToReview.click();
  await expect(page).toHaveURL("/coach#" + outcomeId);
  await expect(benchOutcome).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true })
  ).toBeVisible();

  await openNativeDetails(coachingToolsDetails);
  const secondaryRegion = page.getByRole("region", {
    name: "Training summary and questions",
  });
  await expect(
    secondaryRegion.getByRole("button", {
      name: /^(Create|Update) summary$/,
      exact: true,
    })
  ).toBeVisible();
  await expect(
    secondaryRegion.getByRole("textbox", { name: "Question for Coach" })
  ).toBeVisible();
  const coreBeforeTools = await page.evaluate(() => {
    const decisions = document.querySelector(
      '[data-coach-proposals]',
    );
    const secondary = document.querySelector(
      '[aria-label="Training summary and questions"]'
    );
    if (!decisions || !secondary) return false;
    return Boolean(decisions.compareDocumentPosition(secondary) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(coreBeforeTools).toBe(true);

  const createReview = secondaryRegion.getByRole("button", {
    name: /^(Create|Update) summary$/,
    exact: true,
  });
  await waitForReactHandler(createReview);
  await createReview.click();
  await expect(
    page.getByText("Your summary is updated.", { exact: true })
  ).toBeVisible();
  await expect(page.getByText("Your training summary", { exact: true })).toBeVisible();
  const question = "What evidence is still missing for my bench decision?";
  await secondaryRegion.getByRole("textbox", { name: "Question for Coach" }).fill(question);
  const askCoach = secondaryRegion.getByRole("button", {
    name: "Ask Coach",
    exact: true,
  });
  await waitForReactHandler(askCoach);
  await askCoach.click();
  await expect(page.getByText("Your answer is ready below.")).toBeVisible();
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  await expect(pendingRegion.locator("[id^=recommendation-]")).toHaveCount(2);

  const responsiveViewports = [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ] as const;
  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);
    const actionButtons = pendingRegion.getByRole("button", {
      name: /^(Approve|Reject)$/,
    });
    for (let index = 0; index < (await actionButtons.count()); index += 1) {
      const button = actionButtons.nth(index);
      await button.evaluate((element) =>
        element.scrollIntoView({ block: "center", inline: "nearest" })
      );
      const geometry = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const navigation = document.querySelector("nav.fixed");
        const navigationRect = navigation?.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          bottom: rect.bottom,
          navigationTop: navigationRect?.top ?? Number.POSITIVE_INFINITY,
          navigationVisible: Boolean(
            navigation &&
              navigationRect &&
              navigationRect.width > 0 &&
              navigationRect.height > 0 &&
              getComputedStyle(navigation).visibility !== "hidden"
          ),
          clipped: element.scrollWidth > element.clientWidth + 1,
        };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(geometry.clipped).toBe(false);
      if (geometry.navigationVisible) {
        expect(geometry.bottom).toBeLessThanOrEqual(geometry.navigationTop + 1);
      }
    }
  }

  await page.setViewportSize({ width: 320, height: 700 });
  const squatDecision = pendingRegion
    .locator("section")
    .filter({ hasText: "Barbell Back Squat" })
    .first();
  const decrease = squatDecision.getByRole("button", {
    name: "Decrease load",
    exact: true,
  });
  await decrease.focus();
  await expect(decrease).toBeFocused();
  await decrease.press("Tab");
  await expect(
    squatDecision.getByRole("button", { name: "Increase load", exact: true })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    squatDecision.getByText("Decide later", { exact: true })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    squatDecision.getByRole("button", { name: "Approve", exact: true })
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    squatDecision.getByRole("button", { name: "Reject", exact: true })
  ).toBeFocused();

  const benchDecision = pendingRegion
    .locator("section")
    .filter({ hasText: "Barbell Bench Press" })
    .first();
  const dismissBenchHold = benchDecision.getByRole("button", {
    name: "Dismiss notice",
    exact: true,
  });
  await waitForReactHandler(dismissBenchHold);
  await dismissBenchHold.click();
  await expect(
    pendingRegion.getByRole("heading", {
      name: "Barbell Bench Press",
      exact: true,
    })
  ).toHaveCount(0);
  await openNativeDetails(decisionHistoryDetails);
  await expect(
    recentRegion.getByText("Dismissed", { exact: true })
  ).toHaveCount(1);

  const increaseSquat = squatDecision.getByRole("button", {
    name: "Increase load",
    exact: true,
  });
  await increaseSquat.click();
  const approveEdited = squatDecision.getByRole("button", {
    name: "Approve edited",
    exact: true,
  });
  await waitForReactHandler(approveEdited);
  await approveEdited.click();
  await expect(pendingRegion.locator("[id^=recommendation-]")).toHaveCount(0);
  await expect(
    pendingRegion.getByText("No proposed changes waiting.", {
      exact: true,
    })
  ).toBeVisible();
  await openNativeDetails(decisionHistoryDetails);
  await expect(recentRegion.getByText("Edited", { exact: true })).toBeVisible();
  await expect(recentRegion.getByText("Rejected", { exact: true })).toHaveCount(1);
  await expect(
    recentRegion.getByText("Dismissed", { exact: true })
  ).toHaveCount(1);

  await page.goto("/settings");
  const defaultSize = page.getByRole("radio", { name: /Default 115%/ });
  await waitForReactHandler(defaultSize);
  await defaultSize.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("default");
  expect(browserErrors).toEqual([]);
}

test("recovers one ready progression job through concurrent protected drainers", async ({
  page,
  request,
}) => {
  const unauthorized = await request.post("/api/maintenance/progression");
  expect(unauthorized.status()).toBe(401);

  const exerciseName = "Barbell Back Squat";

  const maintenanceHeaders = {
    authorization: "Bearer local-e2e-maintenance-secret",
  };
  const concurrentDrains = await Promise.all([
    request.post("/api/maintenance/progression", {
      headers: maintenanceHeaders,
    }),
    request.post("/api/maintenance/progression", {
      headers: maintenanceHeaders,
    }),
  ]);
  expect(concurrentDrains.map((response) => response.status())).toEqual([
    200,
    200,
  ]);
  const drainResults = await Promise.all(
    concurrentDrains.map((response) => response.json())
  );
  expect(
    drainResults.reduce(
      (total, result: { attempted: number }) => total + result.attempted,
      0
    )
  ).toBe(1);
  expect(
    drainResults.reduce(
      (total, result: { completed: number }) => total + result.completed,
      0
    )
  ).toBe(1);
  expect(
    drainResults.reduce(
      (
        total,
        result: {
          retryScheduled: number;
          permanentlyFailed: number;
          leaseLost: number;
        }
      ) =>
        total +
        result.retryScheduled +
        result.permanentlyFailed +
        result.leaseLost,
      0
    )
  ).toBe(0);
  await expect
    .poll(async () => {
      const response = await request.post("/api/maintenance/progression", {
        headers: maintenanceHeaders,
      });
      const result = (await response.json()) as {
        after: {
          ready: number;
          processing: number;
          expiredLeases: number;
          failed: number;
          exhausted: number;
        };
      };
      return {
        status: response.status(),
        ready: result.after.ready,
        processing: result.after.processing,
        expiredLeases: result.after.expiredLeases,
        failed: result.after.failed,
        exhausted: result.after.exhausted,
      };
    })
    .toEqual({
      status: 200,
      ready: 0,
      processing: 0,
      expiredLeases: 0,
      failed: 0,
      exhausted: 0,
    });

  await signIn(page);
  await expect
    .poll(
      async () => {
        await page.goto("/coach");
        return page
          .getByRole("region", { name: "Proposed changes" })
          .getByText(exerciseName, { exact: true })
          .count();
      },
      { timeout: 20_000 }
    )
    .toBeGreaterThan(0);

  const suggestions = page.getByRole("region", {
    name: "Proposed changes",
  });
  await expect(
    suggestions.getByText(exerciseName, { exact: true })
  ).toHaveCount(1);
  const exerciseSuggestion = suggestions
    .locator("section")
    .filter({ hasText: exerciseName });
  const approveSuggestion = exerciseSuggestion.getByRole("button", {
    name: "Approve",
    exact: true,
  });
  await waitForReactHandler(approveSuggestion);
  await approveSuggestion.click();
  await expect(suggestions.getByText(exerciseName, { exact: true })).toHaveCount(0);
  await page.getByText("Past decisions and details", {
    exact: true,
  }).click();
  await expect(page.getByText("Recent decisions", { exact: true })).toBeVisible();
  await expect(
    page.getByText(exerciseName, { exact: true }).last()
  ).toBeVisible();
});

test("shows the incomplete workout retry sentence on Today", async ({ page }) => {
  await signIn(page);
  await page.goto("/today?start=retry");
  await expect(
    page.getByRole("alert").filter({ hasText: "Workout not started" })
  ).toContainText(
    "The workout could not be created completely. Nothing was saved — try again."
  );
});

test(
  "makes Review and decisions truthful, decisive, contextual, and accessible",
  verifyReviewAndDecisions
);

test("shows honest empty Review and decisions states", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page, "today-empty.e2e@example.com");
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        preference: document.documentElement.dataset.fontSize,
        rootSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      }))
    )
    .toEqual({ preference: "extra-large", rootSize: expect.closeTo(23.2, 2) });
  await page.goto("/coach");
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true })
  ).toBeVisible();
  await expect(page.getByText("No proposed changes waiting.", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "No proposed changes waiting.",
      { exact: true }
    )
  ).toBeVisible();
  await expect(
    page.getByText(
      "No decisions have been proposed yet. Rule-based checks run from completed planned workouts and recorded pain evidence.",
      { exact: true },
    ),
  ).toHaveCount(0);
  await expect(
    page.getByText("Past decisions and details", { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText("Coaching tools", { exact: true })).toBeVisible();
  await expect(page.getByText("No generated review yet", { exact: true })).toBeHidden();
  await expect(page.getByText("No open-ended answers yet.")).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1
      )
    )
    .toBe(true);
  await page.goto("/settings");
  const defaultSize = page.getByRole("radio", { name: /Default 115%/ });
  await waitForReactHandler(defaultSize);
  await defaultSize.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("default");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/coach");
  await expect(page.getByRole("heading", { name: "Your training summary" })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Create summary", exact: true })).toBeDisabled();
  await page.getByRole("link", { name: "Go to Today", exact: true }).click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/settings");
  await page.getByRole("link", { name: "Privacy and recovery" }).click();
  await expect(page.getByRole("heading", { name: "Data management" })).toBeInViewport();
  await expect(page.getByRole("link", { name: "Recovery and snapshots" })).toBeVisible();
});

test(
  "makes Today one decisive, accessible choice before supporting information",
  verifyDecisiveToday
);

test(
  "keeps the no-history Today state decisive and complete",
  verifyNoHistoryToday
);

test("answers all five History questions without mixing independent activity into strength evidence", async ({
  page,
  context,
  browserName,
}) => {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  const lensTitles = [
    "Progress",
    "Program fit",
    "Pain and constraints",
    "Work capacity",
    "Records",
  ] as const;
  const lensKeys = [
    "progress",
    "program-fit",
    "pain-constraints",
    "work-capacity",
    "records",
  ] as const;

  await signIn(page);
  await page.goto("/history?range=all");
  await expect(
    page.getByRole("heading", { name: "Calendar", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Training calendar", exact: true }),
  ).toBeVisible();
  expect(
    await page.getByText("One thing to review", { exact: true }).count(),
  ).toBeLessThanOrEqual(1);
  await expect(
    page.getByRole("heading", { name: "Five questions", exact: true }),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "Insights", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Explore your training", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Training calendar", exact: true }),
  ).toHaveCount(0);
  await page.waitForLoadState("networkidle");

  await page.getByRole("button", { name: "More History actions" }).click();
  await expect(
    page.getByRole("link", { name: "Prepare training brief", exact: true }),
  ).toHaveAttribute("href", "/export?briefRange=all#training-brief");
  await expect(
    page.getByRole("link", { name: "Downloads & backup", exact: true }),
  ).toHaveAttribute("href", "/export");
  await expect(
    page.getByRole("link", { name: "Open Archive", exact: true }),
  ).toHaveAttribute("href", "/archive");
  await page.keyboard.press("Escape");

  for (const [index, title] of lensTitles.entries()) {
    await page.goto(
      `/history?range=all&view=insights&lens=${lensKeys[index]}`,
    );
    const lens = page.getByRole("article", { name: title, exact: true });
    await expect(lens).toBeVisible();
    await expect(
      lens.getByRole("region", { name: "Short answer", exact: true })
    ).toBeVisible();
    await lens.getByText("Details and calculations", { exact: true }).click();
    await expect(
      lens.getByRole("region", { name: "Details", exact: true })
    ).toBeVisible();
    await expect(
      lens.getByRole("region", {
        name: "About these numbers",
        exact: true,
      })
    ).toBeVisible();
    await expect(
      lens.getByRole("region", { name: "What this means", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(1);
  }

  await page.goto("/history?range=all&view=insights&lens=progress");
  const progressLens = page.getByRole("article", {
    name: "Progress",
    exact: true,
  });
  await expect(progressLens).toContainText(
    "Progress is uncertain; no exact exercise has two comparable best-set observations.",
  );
  await expect(progressLens).toContainText(
    "needs two matching results",
  );
  await expect(progressLens).toContainText("exercise comparisons");

  await page.goto("/history?range=all&view=insights&lens=program-fit");
  const programLens = page.getByRole("article", {
    name: "Program fit",
    exact: true,
  });
  await expect(programLens).toContainText("Program workouts completed");
  await expect(programLens).toContainText("Postponed workouts are not tracked");
  await expect(programLens).toContainText(
    "does not mean every set was completed"
  );

  await page.goto("/history?range=all&view=insights&lens=pain-constraints");
  const painLens = page.getByRole("article", {
    name: "Pain and constraints",
    exact: true,
  });
  await expect(painLens).toContainText(
    "no repeating pattern is clear yet"
  );
  await expect(painLens).toContainText("do not tell us what caused the pain");

  await page.goto("/history?range=all&view=insights&lens=work-capacity");
  const capacityLens = page.getByRole("article", {
    name: "Work capacity",
    exact: true,
  });
  await capacityLens.getByText("Details and calculations", {
    exact: true,
  }).click();
  await expect(capacityLens).toContainText(
    "Not enough matching strength workouts to show a trend.",
  );
  await expect(capacityLens).toContainText("2,280 lb vs Not available");
  await expect(capacityLens).toContainText("Both periods need a recorded weight total");
  await expect(capacityLens).not.toContainText("2,280 lb vs 0 lb");
  await expect(capacityLens).toContainText("Completed working sets");
  await expect(capacityLens).toContainText("Average duration · latest half");
  await expect(
    capacityLens.getByRole("region", {
      name: "Independent activity context",
      exact: true,
    })
  ).toContainText("kept separate");
  await expect(
    page.getByRole("heading", { name: "Weekly workload", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Independent health activities",
      exact: true,
    }),
  ).toBeVisible();

  await page.goto("/history?range=all&view=insights&lens=records");
  const recordsLens = page.getByRole("article", {
    name: "Records",
    exact: true,
  });
  await expect(recordsLens).toContainText(
    "Your best results for 1 exercise.",
  );
  await expect(recordsLens).toContainText("Barbell Back Squat");
  await expect(recordsLens).toContainText("not all-time records");
  await expect(recordsLens).toContainText(
    "A personal best alone does not mean your plan needs to change"
  );

  await page.goto("/history?range=all&view=insights&lens=program-fit");
  await expect(programLens.getByRole("link", {
    name: "Open Review and decisions",
    exact: true,
  })).toHaveCount(0);
  const reviewLink = page.getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Coach", exact: true });
  await waitForReactHandler(reviewLink);
  await reviewLink.focus();
  await expect(reviewLink).toBeFocused();
  await reviewLink.press("Enter");
  await expect(page).toHaveURL(/\/coach$/);
  await expect(
    page.getByRole("heading", { name: "Coach", exact: true })
  ).toBeVisible();
  await page.goto("/history?range=all&view=insights");
  await expect(
    page.getByRole("heading", { name: "Explore your training", exact: true }),
  ).toBeVisible();

  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("extra-large");

  for (const viewport of [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/history?range=all&view=insights");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);

    for (const title of lensTitles) {
      await expect(
        page.getByRole("link", { name: new RegExp(`^${title}\\b`) }),
      ).toBeVisible();
    }

    if (viewport.width === 320) {
      const viewNavigation = page.getByRole("navigation", {
        name: "History views",
      });
      const calendarView = viewNavigation.getByRole("link", {
        name: "Calendar",
        exact: true,
      });
      await calendarView.focus();
      await expect(calendarView).toBeFocused();
      if (browserName !== "webkit") {
        for (const title of ["Insights", "Exercises"]) {
          await page.keyboard.press("Tab");
          await expect(
            viewNavigation.getByRole("link", { name: title, exact: true })
          ).toBeFocused();
        }
      }
      await page.goto("/history?range=all&view=insights&lens=records");
      const records = page.getByRole("article", {
        name: "Records",
        exact: true,
      });
      expect(
        await records.evaluate(
          (element) =>
            element.scrollWidth <= element.clientWidth + 1 &&
            element.scrollHeight <= element.clientHeight + 1,
        ),
      ).toBe(true);
      const finalDecision = records.getByRole("region", {
        name: "What this means",
        exact: true,
      });
      await finalDecision.evaluate((element) =>
        element.scrollIntoView({ block: "center" })
      );
      const decisionBox = await finalDecision.boundingBox();
      const bottomNavigationBox = await page.locator("nav.fixed").boundingBox();
      expect(decisionBox).not.toBeNull();
      expect(bottomNavigationBox).not.toBeNull();
      expect(decisionBox!.y + decisionBox!.height).toBeLessThanOrEqual(
        bottomNavigationBox!.y
      );
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  const defaultSize = page.getByRole("radio", { name: /Default 115%/ });
  await waitForReactHandler(defaultSize);
  await defaultSize.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("default");

  await context.clearCookies();
  await signIn(page, "today-empty.e2e@example.com");
  const emptyAnswers = [
    "No strength-progress answer is available yet",
    "No workouts from your plan were recorded",
    "No pain or discomfort-linked exercise changes",
    "Not enough matching strength workouts",
    "No results to compare for these dates",
  ];
  for (const [index, title] of lensTitles.entries()) {
    await page.goto(`/history?view=insights&lens=${lensKeys[index]}`);
    const lens = page.getByRole("article", { name: title, exact: true });
    await expect(lens).toContainText(emptyAnswers[index]);
    await expect(
      lens.getByRole("region", { name: "What this means", exact: true })
    ).toContainText(
      title === "Program fit"
        ? "A skip or exercise change does not mean your plan needs to change."
        : title === "Records"
          ? "A personal best alone does not mean your plan needs to change."
          : "There is not enough information to suggest a change.",
    );
  }

  await page.goto("/activity/new");
  await page.getByLabel("Title (optional)").fill("Release 1B.3 separation walk");
  await page.getByLabel("Minutes", { exact: true }).fill("90");
  await page.getByLabel("Distance (optional)").fill("7.5");
  const recordActivity = page.getByRole("button", {
    name: "Record activity",
    exact: true,
  });
  await waitForHydratedFormSubmit(recordActivity);
  await recordActivity.click();
  await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
  await expect(
    page.getByRole("heading", {
      name: "Release 1B.3 separation walk",
      exact: true,
    })
  ).toBeVisible();
  await page.goto("/history?view=insights");
  const activitySummary = page
    .getByRole("heading", {
      name: "Independent activities",
      exact: true,
    })
    .locator("xpath=ancestor::*[@data-slot='card'][1]");
  await expect(activitySummary).toContainText("1 activity");
  await expect(activitySummary).toContainText("90 min");
  await expect(activitySummary).toContainText("7.5 km");
  await page.goto("/history?view=insights&lens=work-capacity");
  const activityCapacityLens = page.getByRole("article", {
    name: "Work capacity",
    exact: true,
  });
  await activityCapacityLens.getByText("Details and calculations", {
    exact: true,
  }).click();
  await expect(
    activityCapacityLens.getByRole("region", {
        name: "Independent activity context",
        exact: true,
      })
  ).toContainText("1 independent activity · 90 min");
  for (const [index, title] of lensTitles.entries()) {
    await page.goto(`/history?view=insights&lens=${lensKeys[index]}`);
    const lens = page.getByRole("article", { name: title, exact: true });
    await lens.getByText("Details and calculations", { exact: true }).click();
    const strengthEvidence = lens.getByRole("region", {
      name: "Details",
      exact: true,
    });
    await expect(strengthEvidence).not.toContainText(
      "Release 1B.3 separation walk"
    );
    await expect(strengthEvidence).not.toContainText(/7\.5(?:0)? km/);
  }
  await page.goto("/history?view=insights&lens=progress");
  await expect(
    page.getByRole("article", { name: "Progress", exact: true })
  ).toContainText("No strength-progress answer is available yet");
  await page.goto("/history?view=insights&lens=records");
  await expect(
    page.getByRole("article", { name: "Records", exact: true })
  ).toContainText("No results to compare for these dates");
  const unexpectedBrowserErrors =
    browserName === "webkit" &&
    browserErrors.length === 2 &&
    browserErrors[0] === "Load failed" &&
    browserErrors[1] ===
      "/127.0.0.1:3101/__nextjs_original-stack-frames due to access control checks."
      ? []
      : browserErrors;
  expect(unexpectedBrowserErrors).toEqual([]);
});

test("shows one ambient insight without sending it to Coach", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const browserErrors: string[] = [];
  const coachRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("request", (request) => {
    if (request.url().includes("/api/live-coach/respond")) {
      coachRequests.push(request.url());
    }
  });

  await signInAndStartWorkout(page);
  let currentExercise = page.getByTestId("current-exercise-card");
  await expect(
    currentExercise.getByRole("heading", {
      name: "Romanian Deadlift",
      exact: true,
    }),
  ).toBeVisible();
  await currentExercise.getByLabel("Total load").fill("115");
  await currentExercise
    .getByRole("textbox", { name: "Reps", exact: true })
    .fill("10");
  await page.getByTestId("active-log-set").click();
  const firstRomanianDeadlift = page.getByRole("region", {
    name: "Romanian Deadlift",
    exact: true,
  });
  await expect(firstRomanianDeadlift.getByTestId("completed-sets")).toContainText(
    "Saved",
  );

  // The demo rows deliberately retain legacy-unknown load meaning. Complete
  // one live workout first so the comparison proof comes from a newly saved,
  // fully typed record rather than making the old fixture look more certain.
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    })
    .click();
  let finish = page.getByRole("dialog", { name: "Finish workout" });
  await finish
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("time_limit_reached");
  await finish
    .getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
    .click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  workoutMayBeActive = false;

  await page.goto("/today");
  const dayB = page.getByRole("heading", {
    name: "Day B — Hinge",
    exact: true,
  });
  if ((await dayB.count()) === 0) {
    const alternateDays = page.getByTestId("alternate-program-days");
    await alternateDays.locator("summary").click();
    await page.getByRole("button", { name: /Day B — Hinge/ }).click();
    await expect(dayB).toBeVisible();
  }
  const startAgain = page.getByRole("button", {
    name: /^(?:Train as planned|Start workout)$/,
  });
  await waitForHydratedServerAction(startAgain);
  workoutMayBeActive = true;
  await startAgain.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);

  currentExercise = page.getByTestId("current-exercise-card");
  await expect(
    currentExercise.getByRole("heading", {
      name: "Romanian Deadlift",
      exact: true,
    }),
  ).toBeVisible();
  await currentExercise.getByLabel("Total load").fill("115");
  await currentExercise
    .getByRole("textbox", { name: "Reps", exact: true })
    .fill("10");
  await page.getByTestId("active-log-set").click();
  await dismissRestCockpit(page);

  const insight = page.getByTestId("athlete-insight-active_set");
  await expect(insight).toHaveCount(1);
  await expect(insight).toContainText(
    "Matched your recent Romanian Deadlift best: 115 lb × 10",
  );
  await expect(
    insight.getByText("How calculated", { exact: true }),
  ).toBeVisible();
  const activeLogSet = page.getByTestId("active-log-set");
  await expect(activeLogSet).toBeVisible();
  await expect(
    page
      .getByRole("complementary", { name: "Workout status" })
      .getByTestId("active-log-set"),
  ).toBeVisible();
  await expect(
    currentExercise.getByTestId("athlete-insight-active_set"),
  ).toHaveCount(1);

  await insight.getByRole("button", { name: "Explain", exact: true }).click();
  const coach = page.getByRole("dialog", { name: "Live Coach" });
  await expect(coach).toBeVisible();
  await expect(
    coach.getByText("No Coach messages for this workout yet.", { exact: true }),
  ).toBeVisible();
  const coachQuestion = coach.getByRole("textbox", {
    name: "Question for Live Coach",
  });
  await expect(coachQuestion).toHaveValue(
    /Explain this workout insight in plain language\./,
  );
  await expect(coachQuestion).toHaveValue(/Source records:/);
  await expect(coachQuestion).toHaveValue(
    /This is for reference\. It does not change your plan\./,
  );
  expect(coachRequests).toEqual([]);

  const nearlyFullQuestion = "x".repeat(790);
  await coachQuestion.fill(nearlyFullQuestion);
  await page.keyboard.press("Escape");
  await expect(coach).toHaveCount(0);
  await insight.getByRole("button", { name: "Explain", exact: true }).click();
  await expect(coach).toBeVisible();
  await expect(coachQuestion).toHaveValue(nearlyFullQuestion);
  await expect(coach.getByRole("alert")).toHaveText(
    "There isn't enough room to add this explanation without cutting text. Your current message is unchanged. Send or clear it, then choose Explain again.",
  );
  expect(coachRequests).toEqual([]);

  await coachQuestion.fill("");
  await expect(coach.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await insight.getByRole("button", { name: "Explain", exact: true }).click();
  await expect(coachQuestion).toHaveValue(
    /Explain this workout insight in plain language\./,
  );
  expect(coachRequests).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(coach).toHaveCount(0);
  expect(coachRequests).toEqual([]);

  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    })
    .click();
  finish = page.getByRole("dialog", { name: "Finish workout" });
  await finish
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("time_limit_reached");
  await finish
    .getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
    .click();

  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  workoutMayBeActive = false;
  const summary = page.getByTestId("workout-summary");
  await expect(summary.getByText("1 held", { exact: true })).toBeVisible();
  await expect(
    summary.getByText("How calculated", { exact: true }),
  ).toBeVisible();
  await expect(
    summary.getByRole("link", {
      name: "View comparison workout",
      exact: true,
    }),
  ).toBeVisible();
  expect(coachRequests).toEqual([]);
  expect(browserErrors).toEqual([]);
});

test("signs in and completes a durable workout flow", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  const signInResponse = await signInAndStartWorkout(page);
  expect(signInResponse?.headers()["content-security-policy"]).toContain(
    "default-src 'self'"
  );

  const firstExercise = workoutExerciseCards(page).first();
  const nextSet = page.getByTestId("current-exercise-card");
  const workoutStatus = page.getByRole("complementary", { name: "Workout status" });
  await expect(firstExercise).toBeVisible();
  await expect(nextSet.getByLabel("Total load")).toBeVisible();
  await expect(nextSet.getByText(/^Per side:/)).toBeVisible();
  const weight = nextSet.getByLabel("Total load");
  const reps = nextSet.getByRole("textbox", { name: "Reps", exact: true });
  await weight.fill("95");
  await reps.fill("8");
  await openNativeDetails(nextSet.getByTestId("active-exercise-details"));
  await nextSet.getByRole("radio", { name: /^Hard — RPE 8;/ }).click();
  await expect(nextSet.getByRole("radio", { name: /^Hard — RPE 8;/ })).toBeChecked();
  await nextSet
    .getByRole("button", { name: "Exact RPE / RIR", exact: true })
    .click();
  await nextSet.getByRole("spinbutton", { name: "Exact RPE (1–10)" }).fill("8.5");
  let releaseSave!: () => void;
  const saveMayFinish = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  let saveStarted = false;
  await page.route("**/session/**", async (route) => {
    if (
      !saveStarted &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      saveStarted = true;
      await saveMayFinish;
    }
    await route.continue();
  });
  await page.getByTestId("active-log-set").click();
  await expect.poll(() => saveStarted).toBe(true);
  await expectRestCockpit(page);
  await expect(nextSet).toBeVisible();
  await expect(firstExercise).toContainText("saving");
  releaseSave();
  await expectRestCockpit(page);
  await expect(workoutStatus.getByText(/next set ready/i)).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
  const loggedSet = firstExercise
    .locator('[id^="logged-set-"]')
    .filter({ hasText: "Set 1" })
    .first();
  await expect(loggedSet).toContainText("95 lb");
  await expect(loggedSet).toContainText("RPE 8.5");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem(
          "workout-tracker:active-workout-measurements:v1"
        );
        if (!raw) return null;
        const parsed = JSON.parse(raw) as {
          records?: Array<{ setId?: string | null }>;
        };
        return parsed.records?.[0]?.setId ?? null;
      })
    )
    .toMatch(/^[0-9a-f-]+$/);
  await dismissRestCockpit(page);
  await expect(
    page.getByTestId("active-log-set")
  ).toBeEnabled();
  await openNativeDetails(firstExercise.getByTestId("active-exercise-details"));
  await firstExercise
    .getByRole("button", { name: "Correct set", exact: true })
    .first()
    .click();
  const activeCorrection = page.getByRole("dialog", {
    name: "Edit set 1",
  });
  await activeCorrection.getByLabel("Load", { exact: true }).fill("100");
  await activeCorrection
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await expect(page.getByText("Set saved")).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  await expect(loggedSet).toContainText("100 lb");
  await page.getByRole("button", { name: "Friction log", exact: true }).click();
  const frictionLog = page.getByRole("dialog", {
    name: "Active-workout friction log",
  });
  await expect(frictionLog).toContainText("1 corrections");
  await frictionLog
    .getByRole("button", { name: "Clear friction log", exact: true })
    .click();
  await expect(frictionLog.getByText("No set measurements yet.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(frictionLog).toHaveCount(0);

  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await expect(finish).toBeVisible();
  const saveWorkout = finish.getByRole("button", {
    name: /^(?:Finish early|Save workout)$/,
  });
  const incompleteReason = finish.getByLabel(
    "Why are you finishing this workout early?",
  );
  await expect(incompleteReason).toHaveValue("");
  await expect(saveWorkout).toBeDisabled();
  await incompleteReason.selectOption("time_limit_reached");
  await expect(saveWorkout).toBeEnabled();
  await openNativeDetails(finish.locator("details", {
    hasText: "Optional note and fatigue",
  }));
  await finish
    .getByPlaceholder("Session note (optional) — how did it go?")
    .fill("Phase 1 browser verification");
  await finish.getByRole("button", { name: "3", exact: true }).click();
  await saveWorkout.click();

  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  await expect(page.getByText("Phase 1 browser verification")).toBeVisible();
  await expect(
    page.getByText("Completed with planned work remaining", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/Reason: time limit reached/)).toBeVisible();
  await expect(page.getByText(/100 lb × 8/)).toBeVisible();
  await page.getByRole("button", { name: "Correct set", exact: true }).first().click();
  const correction = page.getByRole("dialog", { name: "Edit set 1" });
  await correction.getByLabel("Reps", { exact: true }).fill("9");
  await correction.getByLabel("Set note", { exact: true }).fill("Reviewed after the workout.");
  await correction.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Set saved")).toBeVisible();
  await expect(page.getByText(/100 lb × 9/)).toBeVisible();
  const correctedSetDetails = page.locator("details").filter({
    hasText:
      /2 saved edits · earlier values kept in Edit history/,
  });
  await openNativeDetails(correctedSetDetails);
  await expect(
    page.getByText(/2 saved edits · earlier values kept in Edit history/),
  ).toBeVisible();
  await expect(
    page.getByText("Reviewed after the workout.", { exact: true }),
  ).toBeVisible();
  expect(browserErrors).toEqual([]);
});

test("keeps every active-workout route reachable with one scroll surface", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", {
      configurable: true,
      value: true,
    });
  });
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signInAndStartWorkout(page);
  const evidenceDirectory = process.env.OPERABILITY_EVIDENCE_DIR
    ? resolve(process.env.OPERABILITY_EVIDENCE_DIR)
    : null;
  if (evidenceDirectory) await mkdir(evidenceDirectory, { recursive: true });
  const currentCard = page.getByTestId("current-exercise-card");
  const statusBar = page.getByRole("complementary", { name: "Workout status" });
  const orientation = page.getByRole("region", {
    name: "Workout progress and upcoming work",
  });

  await expect(page.getByTestId("active-log-set")).toBeVisible();
  await openNativeDetails(
    currentCard.getByTestId("active-exercise-details"),
  );
  const addExtraSet = currentCard.getByRole("button", {
    name: "Add extra set",
    exact: true,
  });
  await expect(addExtraSet).toBeVisible();
  await expect(addExtraSet).toBeEnabled();
  await expect(currentCard).toContainText(
    "Adds ad-hoc work without changing the planned set order.",
  );
  await expect(currentCard.getByRole("button", { name: "Skip set", exact: true })).toBeVisible();
  await expect(currentCard.getByRole("button", { name: "Ask Coach", exact: true })).toBeVisible();
  await expect(currentCard.getByRole("button", { name: "Form guide", exact: true })).toBeVisible();
  const currentLabelId = await currentCard.getAttribute("aria-labelledby");
  expect(currentLabelId).toBeTruthy();
  await expect(page.locator(`#${currentLabelId}`)).toHaveText(/\S+/);
  expect(
    await currentCard.evaluate(
      (element) => Number.parseFloat(getComputedStyle(element).borderTopWidth),
    ),
  ).toBeGreaterThanOrEqual(2);
  await expect(currentCard.getByRole("button", { name: "Add note", exact: true })).toBeVisible();
  await expect(currentCard.getByRole("button", { name: "Pain / no issue", exact: true })).toBeVisible();
  await expect(currentCard.getByRole("button", { name: "Skip exercise", exact: true })).toBeVisible();
  await expect(currentCard.getByRole("heading", {
    name: "Change exercise for this workout",
    exact: true,
  })).toBeVisible();
  await expect(currentCard.getByRole("button", { name: "View alternatives", exact: true })).toBeVisible();
  for (const shortcut of [
    "Easy — RPE 6",
    "OK — RPE 7",
    "Hard — RPE 8",
    "Grind — RPE 9.5",
  ]) {
    await expect(currentCard.getByRole("radio", { name: new RegExp(`^${shortcut}`) })).toBeVisible();
  }
  await expect(statusBar.getByRole("button", { name: "Add training note", exact: true })).toBeVisible();
  await expect(statusBar.getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })).toBeVisible();
  await expect(orientation).not.toContainText("Next:");
  await expect(currentCard.getByText("Next", { exact: true })).toBeVisible();

  await expect(currentCard).toContainText(
    "Ask Coach gives guidance. It does not change the exercise.",
  );
  await expect(currentCard).toContainText(
    "Choose from reviewed alternatives.",
  );
  await expectMinimumWorkoutTouchTargets(currentCard);
  const grindShortcut = currentCard.getByRole("radio", {
    name: /^Grind — RPE 9\.5;/,
  });
  await grindShortcut.focus();
  await page.keyboard.press("Space");
  await expect(grindShortcut).toBeChecked();
  await currentCard
    .getByRole("button", { name: "Exact RPE / RIR", exact: true })
    .click();
  const exactRpe = currentCard.getByLabel("Exact RPE (1–10)", { exact: true });
  await exactRpe.fill("8.5");
  await expect(exactRpe).toHaveValue("8.5");

  for (const fontSize of ["compact", "default", "large", "extra-large"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.fontSize = value;
    }, fontSize);
    for (const width of [320, 375, 390, 440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(statusBar).toBeVisible();
      await expect(page.getByTestId("active-log-set")).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1,
        ),
      ).toBe(true);
      const fixedScrollers = await page.locator("body *").evaluateAll((elements) =>
        elements.filter((element) => {
          const style = getComputedStyle(element);
          return (
            style.position === "fixed" &&
            /(auto|scroll)/.test(style.overflowY) &&
            element.scrollHeight > element.clientHeight + 1
          );
        }).length,
      );
      expect(fixedScrollers).toBe(0);
      const statusBox = await statusBar.boundingBox();
      const bottomNavBox = await page.locator("nav.fixed").boundingBox();
      expect(statusBox).not.toBeNull();
      expect(bottomNavBox).toBeNull();
      if (!statusBox) throw new Error("Fixed workout controls were not measurable.");
      const lowerBoundary = bottomNavBox?.y ?? 844;
      expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(
        lowerBoundary + 1,
      );
      const logSetButton = page.getByTestId("active-log-set");
      await logSetButton.evaluate((element) =>
        element.scrollIntoView({ block: "center" }),
      );
      const reachableLogBox = await logSetButton.boundingBox();
      const settledStatusBox = await statusBar.boundingBox();
      expect(reachableLogBox).not.toBeNull();
      expect(settledStatusBox).not.toBeNull();
      if (!reachableLogBox || !settledStatusBox) {
        throw new Error("The primary set action or status bar was not measurable.");
      }
      expect(reachableLogBox.y)
        .toBeGreaterThanOrEqual(settledStatusBox.y - 1);
      expect(reachableLogBox.y + reachableLogBox.height)
        .toBeLessThanOrEqual(
          settledStatusBox.y + settledStatusBox.height + 1,
        );
      await testInfo.attach(`active-workout-${fontSize}-${width}px`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: "image/png",
      });
      if (evidenceDirectory) {
        await page.screenshot({
          path: resolve(
            evidenceDirectory,
            `${testInfo.project.name || "default"}-${fontSize}-${width}px.png`,
          ),
          fullPage: false,
        });
      }
    }
  }

  await page.evaluate(() => {
    document.documentElement.dataset.fontSize = "extra-large";
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const plannedCard = workoutExerciseCards(page).first();
  const plannedExerciseName =
    await plannedCard.getByRole("heading", { level: 2 }).textContent();
  if (!plannedExerciseName) {
    throw new Error("The planned exercise name was not available.");
  }
  await expect(plannedCard.getByTestId("current-set-entry")).toContainText(
    "Set 1",
  );
  for (let setNo = 1; setNo <= 3; setNo += 1) {
    await openNativeDetails(
      plannedCard.getByTestId("active-exercise-details"),
    );
    await plannedCard
      .getByRole("button", { name: "Skip set", exact: true })
      .click();
    const skipDialog = page.getByRole("dialog", {
      name: `Skip set ${setNo} of ${plannedExerciseName}?`,
    });
    await skipDialog.getByLabel("Reason").selectOption("time_limit_reached");
    await skipDialog
      .getByRole("button", { name: "Skip item", exact: true })
      .click();
    await expect(skipDialog).toHaveCount(0);
    if (setNo < 3) {
      await expect(
        plannedCard
          .getByTestId("active-set-ledger")
          .locator('[data-set-row-state="skipped"]'),
      ).toHaveCount(setNo);
    }
  }
  await expect(
    page.getByTestId("current-exercise-card").getByRole("heading", { level: 2 }),
  ).not.toHaveText(plannedExerciseName);
  // Completed work is available in the explicit overview.
  const overview = page.getByRole("button", { name: "Full workout", exact: true });
  await waitForHydratedReactHandler(overview);
  await overview.click();
  await expect(overview).toHaveAttribute("aria-pressed", "true");
  await plannedCard.getByTestId("exercise-swipe-surface").click();
  await expect(
    plannedCard
      .getByTestId("active-set-ledger")
      .locator('[data-set-row-state="skipped"]'),
  ).toHaveCount(3);
  await openNativeDetails(
    plannedCard.getByTestId("active-exercise-details"),
  );
  const addSet = plannedCard.getByRole("button", {
    name: "Add extra set",
    exact: true,
  });
  await expect(addSet).toBeEnabled();
  await waitForReactHandler(addSet);
  await addSet.focus();
  await expect(addSet).toBeFocused();
  await addSet.click();
  const addedSet = plannedCard.getByTestId("added-set-entry");
  await expect(addedSet).toContainText(
    "Extra set 1 · Added to this workout",
  );
  await expect(addedSet).toBeInViewport();
  await expect(addedSet.locator('input[inputmode="decimal"]').first()).toBeFocused();
  expect(await plannedCard.getByTestId("added-set-entry").count()).toBe(1);
  await expect
    .poll(async () => {
      const before = await page.evaluate(() => window.scrollY);
      await page.waitForTimeout(100);
      const after = await page.evaluate(() => window.scrollY);
      return Math.abs(after - before);
    })
    .toBeLessThan(1);
  const plannedSetThree = plannedCard.getByText("Set 3", { exact: true });
  await expect(plannedSetThree).toBeVisible();
  const positions = await Promise.all([
    plannedSetThree.evaluate((element) => element.getBoundingClientRect().top),
    addedSet.evaluate((element) => element.getBoundingClientRect().top),
    addSet.evaluate((element) => element.getBoundingClientRect().top),
  ]);
  expect(positions[0]).toBeLessThan(positions[1]);
  expect(positions[1]).toBeLessThan(positions[2]);
  const addedWeight = await addedSet
    .locator('input[inputmode="decimal"]')
    .first()
    .inputValue();
  await addedSet
    .locator('input[inputmode="decimal"]')
    .first()
    .fill(String(Number(addedWeight) + 5));
  await addedSet.locator('input[inputmode="decimal"]').first().fill(addedWeight);
  const addedReps = await addedSet
    .locator('input[inputmode="numeric"]')
    .inputValue();
  await page.reload();
  await expect(
    page.getByTestId("current-exercise-card").getByRole("heading", { level: 2 }),
  ).not.toHaveText(plannedExerciseName);
  const refreshedCard = page.getByRole("region", {
    name: plannedExerciseName,
  });
  const refreshedCardToggle = refreshedCard.getByTestId("exercise-swipe-surface");
  await expect(refreshedCardToggle).toHaveAttribute("aria-expanded", "false");
  await refreshedCardToggle.click();
  await expect(refreshedCardToggle).toHaveAttribute("aria-expanded", "true");
  await expect(refreshedCard.getByTestId("added-set-entry")).toContainText(
    "Extra set 1 · Added to this workout",
  );
  await expect(
    refreshedCard
      .getByTestId("added-set-entry")
      .locator('input[inputmode="decimal"]')
      .first(),
  ).toHaveValue(addedWeight);
  await expect(
    refreshedCard
      .getByTestId("added-set-entry")
      .locator('input[inputmode="numeric"]'),
  ).toHaveValue(addedReps);
  await expect(
    refreshedCard.getByTestId("active-exercise-details"),
  ).not.toHaveAttribute("open", "");
  await openNativeDetails(
    refreshedCard.getByTestId("active-exercise-details"),
  );
  await expect(
    refreshedCard.getByRole("button", {
      name: "Add extra set",
      exact: true,
    }),
  ).toBeDisabled();

  await statusBar.getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await expect(finish.getByRole("button", { name: /^(?:Finish early|Save workout)$/ })).toBeVisible();
  await expect(finish.getByRole("button", { name: "Discard workout", exact: true })).toBeVisible();
  await finish.getByRole("button", { name: "Discard workout", exact: true }).click();
  const confirmDiscard = page.getByRole("dialog", { name: /Discard .*\?$/ });
  await expect(confirmDiscard).toContainText(
    "you cannot resume it",
  );
  await confirmDiscard.getByRole("button", { name: "Keep workout", exact: true }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);

  await expect(finish).toBeVisible();
  await finish.getByRole("button", { name: "Discard workout", exact: true }).click();
  const finalDiscard = page.getByRole("dialog", { name: /Discard .*\?$/ });
  await finalDiscard.getByRole("button", { name: "Confirm discard", exact: true }).click();
  await expect(page).toHaveURL(/\/today$/);

  expect(browserErrors.filter((message) => message !== "NEXT_REDIRECT")).toEqual([]);
});
test("keeps pain and substitution lineage reconstructable through History", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signInAndStartWorkout(page);
  const nextSet = page.getByTestId("current-exercise-card");
  const workoutStatus = page.getByRole("complementary", { name: "Workout status" });
  const plannedExercise = (
    await nextSet.getByRole("heading", { level: 2 }).textContent()
  )?.trim();
  if (!plannedExercise) throw new Error("The planned exercise name was not visible.");

  const exerciseNote = "Shoulder-friendly setup on the substituted movement.";
  const painNote = "Sharp at the bottom before changing movements.";
  const setNote = "Comfortable range on the substituted movement.";

  await openNativeDetails(nextSet.getByTestId("active-exercise-details"));
  await nextSet.getByRole("button", { name: "Pain / no issue", exact: true }).click();
  const pain = page.getByRole("dialog", { name: "Pain or discomfort" });
  const severity = pain.getByRole("slider");
  await severity.focus();
  await severity.press("ArrowRight");
  await expect(severity).toHaveAttribute("aria-valuenow", "4");
  await severity.press("ArrowRight");
  await expect(severity).toHaveAttribute("aria-valuenow", "5");
  await expect(pain.getByText("Pain: shoulder 5/10", { exact: true })).toBeVisible();
  await pain.getByPlaceholder("What did it feel like? (optional)").fill(painNote);
  await expect(pain.getByText("Stop this movement today.")).toBeVisible();
  await expect(pain.getByText(/professional opinion, not a workaround/)).toBeVisible();
  await pain.getByRole("button", { name: "Save pain report", exact: true }).click();
  await expect(pain).toHaveCount(0);
  await nextSet.getByRole("button", { name: "View alternatives", exact: true }).click();
  const alternatives = page.getByRole("dialog", {
    name: "Use an alternative for this workout",
  });
  await alternatives.getByRole("button", { name: "Discomfort", exact: true }).click();
  await alternatives
    .getByRole("button", { name: "Browse alternatives", exact: true })
    .click();
  const picker = page.getByRole("dialog").last();
  const supportedAlternative = plannedExercise.includes("Squat")
    ? "Barbell Front Squat"
    : plannedExercise.includes("Deadlift")
      ? "Barbell Glute Bridge"
      : "Barbell Floor Press";
  await picker
    .getByLabel("Search exercise library")
    .fill(supportedAlternative);
  const candidate = picker.getByRole("button", {
    name: `View details for ${supportedAlternative}`,
    exact: true,
  });
  await expect(candidate).toBeVisible();
  const candidateLabel = await candidate.getAttribute("aria-label");
  const performedExercise = candidateLabel?.replace(/^View details for /, "").trim();
  if (!performedExercise) throw new Error("The performed alternative name was not available.");
  await candidate.click();
  await picker.getByRole("button", { name: "Use for this workout", exact: true }).click();
  await expect(
    nextSet.getByRole("heading", {
      name: performedExercise,
      exact: true,
    }),
  ).toBeVisible();
  await waitForEquipmentSelectionsToSettle(page);
  await nextSet.getByLabel("Total load").fill("45");

  await openNativeDetails(nextSet.getByTestId("active-exercise-details"));
  await nextSet.getByRole("button", { name: "Add note", exact: true }).click();
  const noteDialog = page.getByRole("dialog", {
    name: new RegExp(`Add note for ${performedExercise}`),
  });
  await noteDialog.getByRole("textbox", { name: "Exercise note" }).fill(exerciseNote);
  await noteDialog.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(page.getByText("Exercise note saved", { exact: true })).toBeVisible();
  await expect(noteDialog).toHaveCount(0);

  await openNativeDetails(nextSet.getByTestId("active-exercise-details"));
  await nextSet.getByLabel("Set note (optional)", { exact: true }).fill(setNote);
  await page.getByTestId("active-log-set").click();
  await expectRestCockpit(page);
  await workoutStatus.getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  await page
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  await page.getByRole("button", { name: /^(?:Finish early|Save workout)$/ }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);

  await expect(
    page.getByText(`Performed ${performedExercise} instead of ${plannedExercise}.`, {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByText(/alternative · discomfort/i)).toBeVisible();
  await expect(
    page.getByText(`Exercise guidance: ${exerciseNote}`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(setNote, { exact: true })).toBeVisible();
  const painFlags = page.getByRole("heading", { name: "Pain or discomfort" }).locator("..");
  await expect(painFlags).toContainText(plannedExercise);
  await expect(painFlags).toContainText("shoulder 5/10");
  await expect(painFlags).toContainText(painNote);
  expect(browserErrors.filter((message) => message !== "NEXT_REDIRECT")).toEqual([]);
});

test("keeps the final set acknowledgement visible through background return", async ({
  page,
  context,
}) => {
  await signInAndStartWorkout(page);
  const nextSet = page.getByTestId("current-exercise-card");
  const firstName =
    (await nextSet.getByRole("heading", { level: 2 }).textContent())?.trim() ??
    "";

  for (let setNo = 1; setNo <= 2; setNo += 1) {
    await page.getByTestId("active-log-set").click();
    await dismissRestCockpit(page);
    await expect(nextSet.getByTestId("current-set-entry")).toContainText(
      `Set ${setNo + 1}`,
    );
  }

  let releaseFinal!: () => void;
  const finalMayFinish = new Promise<void>((resolve) => {
    releaseFinal = resolve;
  });
  let finalStarted = false;
  await page.route("**/session/**", async (route) => {
    if (
      !finalStarted &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      finalStarted = true;
      await finalMayFinish;
    }
    await route.continue();
  });
  await page.getByTestId("active-log-set").click();
  await expect.poll(() => finalStarted).toBe(true);
  await expectRestCockpit(page);
  await expect(nextSet).toBeVisible();
  const pendingCompletedExercise = page.getByRole("region", { name: firstName });
  await expect(pendingCompletedExercise).toContainText("saving");
  const backgroundPage = await context.newPage();
  await backgroundPage.goto("about:blank");
  await backgroundPage.bringToFront();
  releaseFinal();
  await page.bringToFront();
  await expect(page).toHaveURL(/#workout-rest-status$/);
  await expectRestCockpit(page);
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
    return raw ? (JSON.parse(raw).entries?.length ?? 0) : 0;
  })).toBe(0);
  // Pending work above remains visible in Current set. Once acknowledged,
  // use the explicit overview to inspect all saved sets and corrections.
  const overview = page.getByRole("button", { name: "Full workout", exact: true });
  await waitForHydratedReactHandler(overview);
  await overview.click();
  await expect(overview).toHaveAttribute("aria-pressed", "true");
  const completedExercise = page.getByRole("region", { name: firstName });
  const completedToggle = completedExercise.getByTestId("exercise-swipe-surface");
  if ((await completedToggle.getAttribute("aria-expanded")) !== "true") {
    await completedToggle.click();
  }
  await openNativeDetails(
    completedExercise.getByTestId("active-exercise-details"),
  );
  const acknowledgement = completedExercise.getByTestId("completed-sets");
  await expect(page.getByTestId("active-set-save-receipt")).toHaveCount(0);
  await expect(acknowledgement).toContainText("3 completed");
  await expect(acknowledgement).toContainText("Set 3");
  await expect(acknowledgement).toContainText("Saved");
  const correctionButtons = acknowledgement.getByRole("button", {
    name: "Correct set",
  });
  await expect(correctionButtons).toHaveCount(3);
  await expect(correctionButtons.last()).toBeVisible();
  await expect(acknowledgement).toBeInViewport();
  await backgroundPage.close();
  await page.unrouteAll({ behavior: "wait" });

  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await confirmActiveWorkoutDiscard(page);
  await expect(page).toHaveURL(/\/today$/);
});

test("keeps unreadable device copies private until they are explicitly discarded", async ({
  page,
}) => {
  await signIn(page);
  await page.evaluate(() => {
    localStorage.setItem(
      "workout-tracker:workout-set-outbox:v1",
      JSON.stringify({
        version: 1,
        entries: [{ privateValue: "hidden-workout-copy" }],
      })
    );
    localStorage.setItem(
      "workout-tracker:live-coach-outbox:v1",
      JSON.stringify({
        version: 1,
        entries: [{ privateValue: "hidden-coach-copy" }],
      })
    );
    window.dispatchEvent(new Event("workout-set-outbox-change"));
    window.dispatchEvent(new Event("live-coach-outbox-change"));
  });

  await page.goto("/settings");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await waitForReactHandler(signOut);
  await signOut.click();
  await expect(
    page.getByRole("heading", { name: "Before you sign out" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Discard listed copies and sign out",
    })
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Sign out and keep copies" })
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(
    "Workout sets: 1 unreadable copy not safe for bulk discard."
  );
  await expect(page.getByRole("dialog")).toContainText(
    "Coach messages: 1 unreadable copy not safe for bulk discard."
  );
  await page.getByRole("button", { name: "Stay signed in" }).click();
  await page.goto("/today");

  const workoutQueue = page.getByRole("button", {
    name: "Open sets waiting to save",
  });
  await expect(workoutQueue).toBeVisible();
  await workoutQueue.click();
  await expect(page.getByText("Sets we couldn't read", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("hidden-workout-copy");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  const confirmWorkoutDiscard = page.getByRole("button", {
    name: "Discard saved copy",
    exact: true,
  });
  await expect(confirmWorkoutDiscard).toBeFocused();
  await page.getByRole("button", { name: "Keep it", exact: true }).click();
  const beginWorkoutDiscard = page.getByRole("button", {
    name: "Discard",
    exact: true,
  });
  await expect(beginWorkoutDiscard).toBeFocused();
  await beginWorkoutDiscard.click();
  await expect(confirmWorkoutDiscard).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(workoutQueue).toBeFocused();
  await workoutQueue.click();
  await expect(confirmWorkoutDiscard).toHaveCount(0);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(confirmWorkoutDiscard).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("workout-tracker:workout-set-outbox:v1")
      )
    )
    .toContain("hidden-workout-copy");
  await confirmWorkoutDiscard.click();
  await expect(workoutQueue).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("workout-tracker:workout-set-outbox:v1") ?? ""
      )
    )
    .not.toContain("hidden-workout-copy");

  const coachQueue = page.getByRole("button", {
    name: "Open Live Coach outbox",
  });
  await expect(coachQueue).toBeVisible();
  await coachQueue.click();
  await expect(
    page.getByText("Messages we couldn't read", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText("hidden-coach-copy");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  const confirmCoachDiscard = page.getByRole("button", {
    name: "Discard saved copy",
    exact: true,
  });
  await expect(confirmCoachDiscard).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("workout-tracker:live-coach-outbox:v1")
      )
    )
    .toContain("hidden-coach-copy");
  await confirmCoachDiscard.click();
  await expect(coachQueue).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("workout-tracker:live-coach-outbox:v1") ?? ""
      )
    )
    .not.toContain("hidden-coach-copy");
});

test.describe("device timezone preference", () => {
  test.use({ timezoneId: "America/Vancouver" });

  test("saves the browser timezone as the native-workout default", async ({ page }) => {
    await signIn(page);
    await page.goto("/settings");
    const useDeviceTimezone = page.getByRole("button", {
      name: "Use this device’s timezone",
      exact: true,
    });
    await waitForReactHandler(useDeviceTimezone);
    await useDeviceTimezone.click();
    await expect(page.getByText("Saved America/Vancouver.")).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Workout timezone:/)).toContainText(
      "America/Vancouver"
    );
  });
});

test("groups every saved equipment item into accessible family cards at all app sizes", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signIn(page);
  await page.goto("/settings");

  const expectedFamilies = [
    "Bars & weight plates",
    "Dumbbells & handheld weights",
    "Racks, benches & stations",
    "Bands & suspension",
    "Conditioning machines",
    "Conditioning tools",
  ];
  for (const name of expectedFamilies) {
    await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  }

  const barsButton = page.getByRole("button", {
    name: /Bars & weight plates/,
  });
  await waitForReactHandler(barsButton);
  await expect(barsButton).toHaveAttribute("aria-expanded", "false");
  await barsButton.click();
  await expect(barsButton).toHaveAttribute("aria-expanded", "true");
  const barsRegion = page.getByRole("region", {
    name: "Bars & weight plates items",
  });
  await expect(barsRegion.getByText("Olympic barbell (45 lb)")).toBeVisible();
  await expect(barsRegion.getByText("EZ curl bar (18 lb)")).toBeVisible();
  await expect(barsRegion.getByText("Weight plates", { exact: true })).toBeVisible();
  await expect(barsRegion.getByText("Olympic plates", { exact: true })).toHaveCount(0);
  await expect(barsRegion.getByText("45 lb × 2", { exact: true })).toBeVisible();
  await expect(barsRegion.getByText("2.5 lb × 2", { exact: true })).toBeVisible();

  const bandsButton = page.getByRole("button", { name: /Bands & suspension/ });
  await bandsButton.click();
  const bandsRegion = page.getByRole("region", { name: "Bands & suspension items" });
  await expect(bandsRegion.getByText("Bodylastics resistance bands")).toBeVisible();
  await expect(bandsRegion.getByText("Brand: Bodylastics", { exact: true })).toBeVisible();

  await expect(page.getByText(/Bodyweight exercises are always available/)).toHaveCount(1);
  await expect(page.getByRole("button", { name: /No-equipment training/ })).toHaveCount(0);
  await expect(page.getByText("Bodyweight", { exact: true })).toHaveCount(0);

  const sizes = ["Compact", "Default", "Large", "Extra large"];
  const viewports = [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 700 },
  ];
  for (const size of sizes) {
    const radio = page.getByRole("radio", { name: new RegExp(`^${size}`) });
    await radio.click();
    await expect(radio).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(250);
      const layout = await page.evaluate(() => {
        const viewportWidth = document.documentElement.clientWidth;
        const offenders = [...document.querySelectorAll<HTMLElement>("body *")]
          .map((element) => ({ element, rect: element.getBoundingClientRect() }))
          .filter(
            ({ rect }) =>
              rect.width > 0 &&
              (rect.right > viewportWidth + 1 || rect.left < -1)
          )
          .slice(0, 8)
          .map(({ element, rect }) => ({
            tag: element.tagName,
            text: element.textContent?.trim().slice(0, 60),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            className: element.className,
          }));
        return {
          fits:
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1,
          offenders,
        };
      });
      expect(
        layout.fits,
        `${size} at ${viewport.width}px overflowed: ${JSON.stringify(layout.offenders)}`
      ).toBe(true);
      const familyButton = page.locator("[data-equipment-family] > button").first();
      const box = await familyButton.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  }

  for (const button of await page.locator("[data-equipment-family] > button").all()) {
    if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  }
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1
      )
    )
    .toBe(true);
  expect(browserErrors).toEqual([]);
});

test("confirms one complete quick log and shows its stored units in History", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signIn(page);
  await page.getByRole("button", { name: "Add training", exact: true }).click();
  const addTraining = page.getByRole("dialog", { name: "Add training" });
  await addTraining.locator("details > summary").click();
  await page
    .getByPlaceholder(/e\.g\. "Bench 135/)
    .fill("Barbell Back Squat 100kg x 8,7");
  await page.getByRole("button", { name: "Review entry", exact: true }).click();
  await expect(page.getByText("Confirm before saving", { exact: true })).toBeVisible();
  await expect(page.getByText("→ Barbell Back Squat", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const quickLogInput = page.getByPlaceholder(/e\.g\. "Bench 135/);
  await expect(quickLogInput).toBeVisible();
  await expect(quickLogInput).toHaveValue("");

  await addTraining.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "History", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Training calendar", exact: true }),
  ).toBeVisible();
  const quickLogDay = page.locator("[data-calendar-action]").filter({
    hasText: "Quick log",
  }).first();
  await expect(quickLogDay).toBeVisible();
  const opensChooser = await quickLogDay.getAttribute("aria-haspopup");
  await quickLogDay.click();
  if (opensChooser === "dialog") {
    const quickLog = page
      .getByRole("dialog", { name: "Choose a record" })
      .getByRole("link", { name: /Quick log/ })
      .first();
    await expect(quickLog).toBeVisible();
    await quickLog.click();
  }
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+(?:\?.*)?$/);
  await expect(page.getByText(/100 kg × 8/)).toBeVisible();
  await expect(page.getByText(/100 kg × 7/)).toBeVisible();
  expect(browserErrors).toEqual([]);
});

test("clears AI history through Settings and restores Coach history from Archive", async ({
  page,
}, testInfo) => {
  const baseQuestion = "What should I focus on in my next workout?";
  const question =
    testInfo.repeatEachIndex === 0
      ? baseQuestion
      : `${baseQuestion} Repetition ${testInfo.repeatEachIndex + 1}.`;
  await signIn(page);
  await page.goto("/coach");
  await openNativeDetails(
    page
      .getByText("Coaching tools", { exact: true })
      .locator("xpath=ancestor::details[1]"),
  );
  await waitForReactHandler(
    page.getByRole("button", { name: /^(Create|Update) summary$/, exact: true })
  );
  await page.getByRole("textbox", { name: "Question for Coach" }).fill(question);
  await page.getByRole("button", { name: "Ask Coach", exact: true }).click();
  await expect(page.getByText("Your answer is ready below.")).toBeVisible();
  await expect(page.getByText(question, { exact: true })).toBeVisible();

  await page.goto("/settings");
  const clearHistory = page.getByRole("button", {
    name: "Clear AI and Coach history",
    exact: true,
  });
  const clearHistoryHeading = page.getByRole("heading", {
    name: "Clear AI and Coach history?",
  });
  await waitForReactHandler(clearHistory);
  await clearHistory.click();
  await expect(clearHistoryHeading).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("imported analyses and Review proposals");
  await expect(page.getByRole("dialog")).toContainText("You can restore messages, answers and reviews");
  await expect(page.getByText(/[1-9]\d* Coach records?/)).toBeVisible();
  await page
    .getByRole("button", { name: "Create safety copy and clear", exact: true })
    .click();
  await expect(page.getByText("AI and Coach history cleared")).toBeVisible();
  await expect(clearHistoryHeading).not.toBeVisible();
  await expect(clearHistory).toBeDisabled();

  await page.goto("/archive?type=ai");
  await expect(page.getByText("Archived AI and Coach history")).toBeVisible();
  const restore = page.getByRole("button", { name: "Restore", exact: true });
  await waitForReactHandler(restore);
  await restore.click();
  await expect(page.getByText("Record restored")).toBeVisible();
  await expect(page.getByText("Archived AI and Coach history")).toHaveCount(0);
  await page.goto("/coach");
  await openNativeDetails(
    page
      .getByText("Coaching tools", { exact: true })
      .locator("xpath=ancestor::details[1]"),
  );
  await page.getByText("Previous questions and answers", { exact: true }).click();
  await expect(page.getByText(question, { exact: true })).toBeVisible();
});

test("keeps snapshot edits after an interrupted request and offers a safe return from an unavailable preview", async ({ page }) => {
  await signIn(page);
  await page.goto("/recovery");
  const name = page.getByRole("textbox", { name: "Snapshot name", exact: true });
  const create = page.getByRole("button", { name: "Create snapshot now", exact: true });
  await waitForReactHandler(create);
  await name.fill("Unconfirmed safety copy");
  await page.route("**/recovery", async (route) => {
    if (route.request().method() === "POST") return route.abort("failed");
    await route.continue();
  });
  await create.click();
  await expect(page.getByRole("alert").filter({ hasText: "Check Recovery before trying again" })).toBeVisible();
  await expect(name).toHaveValue("Unconfirmed safety copy");
  await expect(create).toBeEnabled();
  await page.unroute("**/recovery");

  await page.goto("/recovery/00000000-0000-4000-8000-123456789abc/restore");
  await expect(page.getByText("Preview unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText(/Verified snapshot was not found|SELECT .*data_snapshots/)).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Recovery" }).click();
  await expect(page.getByRole("heading", { name: "Recovery", exact: true })).toBeVisible();
});

test("downloads one canonical full backup with intact workout relationships", async ({
  page,
}, testInfo) => {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signIn(page);
  await page.goto("/export");
  await page.waitForLoadState("networkidle");
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/export/json") requests++;
  });
  const trigger = page.getByRole("button", { name: "Download full backup", exact: true });
  const prompt = page.getByRole("dialog", { name: "Download this backup?" });
  await trigger.click();
  await expect(prompt).toContainText("current and archived records");
  await expect(prompt).toContainText("Anyone with the file can read");
  await prompt.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(prompt).toBeHidden();
  expect(requests).toBe(0);

  await trigger.click();
  const downloadPromise = page.waitForEvent("download");
  await prompt.getByRole("button", { name: "Download unencrypted JSON", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(
    /^workout-tracker-backup-\d{4}-\d{2}-\d{2}\.json$/
  );
  const path = testInfo.outputPath("canonical-backup.json");
  await download.saveAs(path);
  const backup = JSON.parse(await readFile(path, "utf8")) as {
    format: string;
    schemaVersion: string;
    recordCounts: Record<string, number>;
    canonical: { tables: Record<string, Array<Record<string, unknown>>> };
  };
  expect(requests).toBe(1);
  await expect(prompt).toBeHidden();
  expect(backup.format).toBe("workout-tracker-canonical-backup");
  expect(backup.schemaVersion).toBe("38");
  expect(backup.canonical.tables.users).toHaveLength(1);
  expect(backup.canonical.tables.workout_sessions.length).toBeGreaterThan(0);
  expect(backup.recordCounts.workout_sessions).toBe(
    backup.canonical.tables.workout_sessions.length
  );

  const sessionIds = new Set(
    backup.canonical.tables.workout_sessions.map(({ id }) => id)
  );
  const sessionExerciseIds = new Set(
    backup.canonical.tables.session_exercises.map(({ id }) => id)
  );
  expect(
    backup.canonical.tables.session_exercises.every(({ session_id }) =>
      sessionIds.has(session_id)
    )
  ).toBe(true);
  expect(
    backup.canonical.tables.completed_sets.every(({ session_exercise_id }) =>
      sessionExerciseIds.has(session_exercise_id)
    )
  ).toBe(true);
  expect(browserErrors).toEqual([]);
});

test("reviews and imports a complete Hevy CSV workout into History", async ({
  page,
}) => {
  await installNextDevelopmentRefreshControl(page);
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  async function openImports() {
    await page.getByRole("link", { name: "Program", exact: true }).click();
    const menu = page.getByRole("button", { name: "More Program actions" });
    await waitForHydratedReactHandler(menu);
    await menu.click();
    await page.getByRole("menuitem", { name: "Import routine", exact: true }).click();
    await expect(page).toHaveURL(/\/program\/import$/);
  }

  await signIn(page);
  await openImports();
  const reviewFile = page.getByRole("button", {
    name: "Review file",
    exact: true,
  });
  await waitForReactHandler(reviewFile);
  // The import completion route opens the owner's current calendar month.
  // Keep this synthetic workout in that month so the test does not expire at
  // a calendar rollover while retaining a deterministic performed time.
  const now = new Date();
  const importDate = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Toronto",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);
  const calendarDateLabel = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Toronto",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(now);
  const csv = [
    "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_lbs,reps,distance_km,duration_seconds,rpe",
    `"E2E Hevy Workout","${importDate}, 12:00 AM","${importDate}, 12:30 AM","Browser-imported session","Barbell Bench Press","","Controlled rep",0,"normal",135,8,"","",8`,
    `"E2E Hevy Workout","${importDate}, 12:00 AM","${importDate}, 12:30 AM","Browser-imported session","Barbell Bench Press","","Controlled rep",1,"normal",145,6,"","",9`,
  ].join("\n");
  await page.getByLabel("Hevy CSV export").setInputFiles({
    name: "hevy-e2e.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await reviewFile.click();

  await expect(page.getByText("1", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("2", { exact: true }).first()).toBeVisible();
  const accept = page.getByRole("button", {
    name: "Accept 1 safe match",
    exact: true,
  });
  await expect(accept).toBeEnabled();
  await accept.click();
  await expect(
    page.getByText("Every exercise has a decision.", { exact: false })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Import 1 workouts", exact: true })
    .click();

  await expect(page).toHaveURL(/\/history\?imported=1$/);
  const directImportedWorkout = page.getByRole("link", {
    name: /Open E2E Hevy Workout/,
  });
  const importDayChooser = page.getByRole("button", {
    name: new RegExp(
      `^${calendarDateLabel}: Choose from \\d+ records$`,
    ),
  });
  await expect
    .poll(
      async () =>
        (await directImportedWorkout.count()) +
        (await importDayChooser.count()),
    )
    .toBe(1);
  if ((await importDayChooser.count()) === 1) {
    await importDayChooser.click();
    const chooser = page.getByRole("dialog", { name: "Choose a record" });
    await expect(chooser).toBeVisible();
    const importedWorkout = chooser.getByRole("link", {
      name: /^E2E Hevy Workout\b/,
    });
    await expect(importedWorkout).toBeVisible();
    await importedWorkout.click();
  } else {
    await expect(directImportedWorkout).toBeVisible();
    await directImportedWorkout.click();
  }
  await expect(page.getByText(/Imported records/).first()).toBeVisible();
  const technical = page.locator("#technical-record");
  await openNativeDetails(technical);
  const sourceDetails = technical
    .getByRole("heading", { name: "Original record details", exact: true })
    .locator("..");
  await expect(sourceDetails).toContainText("Import source");
  await expect(sourceDetails).toContainText("hevy");
  await expect(page.getByText(/135 lb × 8/)).toBeVisible();
  await expect(page.getByText(/145 lb × 6/)).toBeVisible();
  await expect(page.getByText("Browser-imported session", { exact: true })).toBeVisible();

  // The list only contains summaries. A failed preview must never enable
  // archiving. Retrying the read and cancelling must leave History intact.
  await openImports();
  const archiveButton = (tab: typeof page) => tab
    .getByRole("group", { name: "hevy-e2e.csv", exact: true }).first()
    .getByRole("button", { name: "Archive import", exact: true });
  const archiveTrigger = archiveButton(page);
  await expect(archiveTrigger).toBeVisible();
  const previewRequests: string[] = [];
  await page.route("**/program/import", async (route) => {
    const action = route.request().headers()["next-action"];
    if (!action) return route.continue();
    previewRequests.push(action);
    if (previewRequests.length === 1) {
      return route.fulfill({ status: 200, contentType: "text/plain", body: "Unavailable" });
    }
    return route.continue();
  });
  await archiveTrigger.click();
  const archiveDialog = page.getByRole("dialog", { name: "Archive hevy-e2e.csv?" });
  await expect(archiveDialog.getByRole("alert")).toContainText("could not load the preview");
  const confirmArchive = archiveDialog.getByRole("button", { name: "Create snapshot and archive" });
  await expect(confirmArchive).toHaveCount(0);
  await archiveDialog.getByRole("button", { name: "Retry preview" }).click();
  await expect(confirmArchive).toBeEnabled();
  await expect(archiveDialog).toContainText("2 sets");
  await archiveDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(archiveDialog).toBeHidden();
  await archiveTrigger.click();
  await expect(confirmArchive).toBeEnabled();
  await archiveDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(archiveDialog).toBeHidden();
  expect(previewRequests).toHaveLength(3);
  expect(new Set(previewRequests).size).toBe(1);
  await expect(archiveTrigger).toBeVisible();

  // Exercise the verified backup, the locked write and recovery on the same
  // synthetic import. Verify the result independently in a fresh tab.
  await archiveTrigger.click();
  await expect(confirmArchive).toBeEnabled();
  await confirmArchive.click();
  const receipt = page.locator("[data-sonner-toast]").filter({ hasText: "Import batch archived" });
  await expect(receipt).toBeVisible();
  await expect(archiveTrigger).toHaveCount(0);
  await receipt.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Import batch restored", { exact: true })).toBeVisible();
  await expect(archiveTrigger).toBeVisible();
  const restored = await page.context().newPage();
  try {
    await restored.goto("/program/import");
    const restoredButton = archiveButton(restored);
    await expect(restoredButton).toBeVisible();
    await waitForHydratedReactHandler(restoredButton);
    await restoredButton.click();
    const preview = restored.getByRole("dialog", { name: "Archive hevy-e2e.csv?" });
    await expect(preview).toContainText("2 sets");
  } finally {
    await restored.close();
  }
  expect(browserErrors).toEqual([]);
});

test("loads each History calendar window on demand", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await signIn(page);
  await page.goto(
    "/history?range=all&calendarView=month&calendarDate=2024-07-13"
  );
  await expect(
    page.getByText("Training calendar", { exact: true })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "July 2024" })).toBeVisible();

  const previousMonth = page.getByRole("button", { name: "Previous month" });
  await waitForReactHandler(previousMonth);
  await previousMonth.click();
  await expect(page).toHaveURL(/calendarView=month&calendarDate=2024-06-01/);
  await expect(page.getByRole("heading", { name: "June 2024" })).toBeVisible();

  const yearView = page.getByRole("button", { name: "Year", exact: true });
  await waitForReactHandler(yearView);
  await yearView.click();
  await expect(page).toHaveURL(/calendarView=year&calendarDate=2024-06-01/);
  await expect(page.getByRole("heading", { name: "2024", exact: true })).toBeVisible();
  expect(browserErrors).toEqual([]);
});

test("keeps an offline set visible while the next set stays available", async ({
  page,
  context,
}) => {
  const offlineSetNote = "Offline set note survives queue and replay.";
  await signInAndStartWorkout(page);
  const firstExercise = workoutExerciseCards(page).first();
  const nextSet = page.getByTestId("current-exercise-card");
  const weight = nextSet.getByLabel("Total load");
  const reps = nextSet.getByRole("textbox", { name: "Reps", exact: true });
  await openNativeDetails(nextSet.getByTestId("active-exercise-details"));
  const note = nextSet.getByLabel("Set note (optional)");
  await weight.fill("95");
  await reps.fill("8");
  await note.fill(offlineSetNote);

  await context.setOffline(true);
  await page.getByTestId("active-log-set").click();
  await expect(
    firstExercise.getByText("Unsaved on this device", { exact: true })
  ).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { entries?: Array<{ note?: unknown }> };
        return parsed.entries?.[0]?.note ?? null;
      })
    )
    .toBe(offlineSetNote);

  await dismissRestCockpit(page);
  await expect(page.getByTestId("active-log-set"))
    .toBeEnabled();

  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await expect(
    page.getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
  ).toBeDisabled();
  await expect(page.getByRole("alert")).toContainText(
    "1 set is still saving. Try again or remove it before finishing.",
  );
  await page.keyboard.press("Escape");

  let releaseFirst!: () => void;
  const firstMayFinish = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let actionRequests = 0;
  await page.route("**/session/**", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      actionRequests += 1;
      if (actionRequests === 1) await firstMayFinish;
    }
    await route.continue();
  });

  await context.setOffline(false);
  await expect.poll(() => actionRequests).toBe(1);
  await page.waitForTimeout(300);
  expect(actionRequests).toBe(1);
  releaseFirst();

  await expect(page.getByTestId("active-log-set"))
    .toBeEnabled();
  await expect.poll(() => actionRequests).toBe(1);
  // An enabled next-set control is intentionally available before save acknowledgement.
  // Wait for replay's durable acknowledgement before checking the saved server record.
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
    const envelope = JSON.parse(raw ?? "null") as { entries?: unknown[] } | null;
    return envelope?.entries?.length ?? 0;
  })).toBe(0);

  await page.reload();
  await openNativeDetails(firstExercise.getByTestId("active-exercise-details"));
  const savedSet = firstExercise
    .locator('[id^="logged-set-"]')
    .filter({ hasText: "Set 1" })
    .first();
  await expect(savedSet).toBeVisible();
  await expect(savedSet).toContainText("95 lb");
  await firstExercise
    .getByRole("button", { name: "Correct set", exact: true })
    .first()
    .click();
  const savedCorrection = page.getByRole("dialog", {
    name: "Edit set 1",
  });
  await expect(
    savedCorrection.getByRole("textbox", { name: "Set note", exact: true }),
  ).toHaveValue(offlineSetNote);
  await page.keyboard.press("Escape");
  await expect(savedCorrection).toHaveCount(0);

  const finishWorkout = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    });
  await waitForReactHandler(finishWorkout);
  await finishWorkout.click();
  await page
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  await page.getByRole("button", { name: /^(?:Finish early|Save workout)$/ }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  await expect(page.getByText(offlineSetNote, { exact: true })).toBeVisible();
});

test("retries a set automatically after one server 500 and still finishes", async ({
  page,
}) => {
  await signInAndStartWorkout(page);
  let actionRequests = 0;
  await page.route("**/session/**", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      actionRequests += 1;
      if (actionRequests === 1) {
        await route.fulfill({ status: 500, body: "Injected server failure" });
        return;
      }
    }
    await route.continue();
  });

  // Set entry and acknowledgement stay together in the exercise card.
  const nextSet = page.getByTestId("current-exercise-card");
  const recordedExercise = workoutExerciseCards(page).first();
  await nextSet.locator('input[inputmode="decimal"]').first().fill("95");
  await nextSet.locator('input[inputmode="numeric"]').first().fill("8");
  await page.getByTestId("active-log-set").click();

  await expect(recordedExercise.getByTestId("completed-sets"))
    .toContainText("Saved");
  expect(actionRequests).toBeGreaterThanOrEqual(2);
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await page
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  await page
    .getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
    .click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
});

test("a parked set pauses only its exercise while another exercise saves", async ({
  page,
}) => {
  await signInAndStartWorkout(page);
  const exercises = workoutExerciseCards(page);
  const firstExercise = exercises.first();
  const secondExercise = exercises.nth(1);
  const firstExerciseId = (await firstExercise.getAttribute("id"))!.replace(
    "exercise-",
    ""
  );
  let releaseFirstFailure!: () => void;
  const firstFailureMayFinish = new Promise<void>((resolve) => { releaseFirstFailure = resolve; });
  let failedExerciseRequests = 0;
  await page.route("**/session/**", async (route) => {
    const request = route.request();
    if (
      request.method() === "POST" &&
      request.headers()["next-action"] &&
      request.postData()?.includes(firstExerciseId)
    ) {
      failedExerciseRequests += 1;
      if (failedExerciseRequests === 1) await firstFailureMayFinish;
      await route.fulfill({ status: 500, body: "Injected persistent failure" });
      return;
    }
    await route.continue();
  });

  // Each expanded exercise owns its next exact pending occurrence.
  const nextSet = page.getByTestId("current-exercise-card");
  await nextSet.locator('input[inputmode="decimal"]').first().fill("95");
  await nextSet.locator('input[inputmode="numeric"]').first().fill("8");
  await page.getByTestId("active-log-set").click();
  await expect.poll(() => failedExerciseRequests).toBe(1);
  releaseFirstFailure();
  // Request arrival precedes the durable failure receipt. Wait for that receipt
  // before accelerating retries, or the first response itself can park the set.
  await expect.poll(() => page.evaluate((sessionExerciseId) => {
    const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
    const envelope = JSON.parse(raw ?? "null") as {
      entries?: Array<{ sessionExerciseId?: string; attemptCount?: number }>;
    } | null;
    return envelope?.entries?.find((entry) => entry.sessionExerciseId === sessionExerciseId)?.attemptCount ?? 0;
  }, firstExerciseId)).toBeGreaterThanOrEqual(1);
  await page.evaluate((sessionExerciseId) => {
    const key = "workout-tracker:workout-set-outbox:v1";
    const envelope = JSON.parse(localStorage.getItem(key) ?? "null") as {
      entries: Array<Record<string, unknown>>;
    };
    const entry = envelope.entries.find(
      (candidate) => candidate.sessionExerciseId === sessionExerciseId
    );
    if (!entry) throw new Error("Queued E2E set was not found");
    entry.status = "queued";
    entry.attemptCount = 5;
    entry.nextAttemptAtISO = null;
    localStorage.setItem(key, JSON.stringify(envelope));
    window.dispatchEvent(new Event("workout-set-outbox-change"));
  }, firstExerciseId);
  await expect.poll(() => failedExerciseRequests).toBeGreaterThanOrEqual(2);
  await expect(firstExercise.getByText("Save failed", { exact: true })).toBeVisible();

  await dismissRestCockpit(page);
  await page.getByRole("button", { name: "Full workout", exact: true }).click();
  await secondExercise.getByTestId("exercise-swipe-surface").click();
  await secondExercise.locator('input[inputmode="decimal"]').first().fill("50");
  await secondExercise.locator('input[inputmode="numeric"]').first().fill("10");
  await secondExercise
    .getByRole("button", { name: "Log set", exact: true })
    .click();
  // Logging out of order keeps the second exercise current during rest.
  await expect(secondExercise).toHaveAttribute("data-testid", "current-exercise-card");
  await expect(secondExercise.getByTestId("exercise-swipe-surface")).toContainText(
    "1 of 3 sets",
  );
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
    if (!raw) return [];
    const envelope = JSON.parse(raw) as {
      entries?: Array<{ sessionExerciseId?: string }>;
    };
    return (envelope.entries ?? []).map((entry) => entry.sessionExerciseId);
  })).toEqual([firstExerciseId]);

  const firstExerciseToggle = firstExercise.getByTestId("exercise-swipe-surface");
  if ((await firstExerciseToggle.getAttribute("aria-expanded")) !== "true") {
    await firstExerciseToggle.click();
  }
  const removeParkedSet = firstExercise.getByRole("button", {
    name: "Discard device copy",
    exact: true,
  });
  await removeParkedSet.evaluate((element) =>
    element.scrollIntoView({ block: "center" })
  );
  await removeParkedSet.click();
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await page
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("technical_app_issue");
  await page
    .getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
    .click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
});

test("keeps a stale-tab rejection visible until the user resolves it", async ({
  page,
  context,
}) => {
  await installNextDevelopmentRefreshControl(page);
  await signInAndStartWorkout(page);
  const sessionUrl = page.url();
  const activeRefreshControl =
    await installNextDevelopmentRefreshControl(page);
  activeRefreshControl.freeze();
  const stalePage = await context.newPage();
  const staleRefreshControl =
    await installNextDevelopmentRefreshControl(stalePage);
  await stalePage.goto(sessionUrl);
  const staleNextSet = stalePage.getByTestId("current-exercise-card");
  await expect(staleNextSet).toBeVisible();
  await waitForReactHandler(
    stalePage.getByTestId("active-log-set")
  );
  staleRefreshControl.freeze();
  activeRefreshControl.resume();

  const activeNextSet = page.getByTestId("current-exercise-card");
  await waitForReactHandler(
    page.getByTestId("active-log-set")
  );
  await activeNextSet.getByLabel("Total load").fill("95");
  await activeNextSet.getByRole("textbox", { name: "Reps", exact: true }).fill("8");
  await page.getByTestId("active-log-set").click();
  await expectRestCockpit(page);
  const finishWorkout = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    });
  await waitForReactHandler(finishWorkout);
  await finishWorkout.click();
  await page
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  const saveWorkout = page.getByRole("button", {
    name: /^(?:Finish early|Save workout)$/,
  });
  await waitForReactHandler(saveWorkout);
  await saveWorkout.click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  staleRefreshControl.resume();

  const staleExercise = workoutExerciseCards(stalePage).first();
  await staleNextSet.getByLabel("Total load").fill("100");
  await staleNextSet.getByRole("textbox", { name: "Reps", exact: true }).fill("7");
  await stalePage.getByTestId("active-log-set").click();
  await expect(staleExercise.getByText(/Save failed/)).toBeVisible();
  await stalePage
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await expect(
    stalePage.getByRole("button", { name: /^(?:Finish early|Save workout)$/ })
  ).toBeDisabled();
  await stalePage.keyboard.press("Escape");

  let releaseRetry!: () => void;
  const retryMayFinish = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let retryStarted = false;
  await context.route("**/*", async (route) => {
    if (
      !retryStarted &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      retryStarted = true;
      await retryMayFinish;
    }
    await route.continue();
  });
  const retryStaleSet = staleExercise.getByRole("button", {
    name: "Retry save",
    exact: true,
  });
  await waitForReactHandler(retryStaleSet);
  await retryStaleSet.click();
  await expect.poll(() => retryStarted).toBe(true);
  await expect(
    staleExercise.getByText("Retrying", { exact: true })
  ).toBeVisible();
  releaseRetry();
  await expect(
    staleExercise.getByText("Save failed", { exact: true })
  ).toBeVisible();
  await context.unrouteAll({ behavior: "wait" });
  await staleExercise.getByRole("button", { name: "Discard device copy", exact: true }).click();
  await expect(staleExercise.getByText("Save failed", { exact: true })).toHaveCount(0);
  await stalePage.close();
});

test("keeps unsynced sets with their owner across sign-out and account changes", async ({
  page,
  context,
}, info) => {
  await signInAndStartWorkout(page);
  const nextSet = page.getByTestId("current-exercise-card");
  await nextSet.getByLabel("Total load").fill("95");
  await nextSet.getByRole("textbox", { name: "Reps", exact: true }).fill("8");

  await context.setOffline(true);
  await page.getByTestId("active-log-set").click();
  const pendingExercise = workoutExerciseCards(page).first();
  await expect(
    pendingExercise.getByText("Unsaved on this device", { exact: true })
  ).toBeVisible();

  const originalOwnerId = await page.evaluate(() => {
    const key = "workout-tracker:workout-set-outbox:v1";
    const envelope = JSON.parse(localStorage.getItem(key) ?? "null") as {
      version: number;
      entries: Array<{
        ownerId: string;
        status: string;
        attemptCount: number;
        nextAttemptAtISO: string | null;
        lastAttemptAtISO: string | null;
        lastError: string | null;
      }>;
    };
    const entry = envelope.entries[0];
    entry.status = "needs_attention";
    entry.attemptCount = 1;
    entry.nextAttemptAtISO = null;
    entry.lastAttemptAtISO = new Date().toISOString();
    entry.lastError = "E2E-held device copy";
    localStorage.setItem(key, JSON.stringify(envelope));
    window.dispatchEvent(new Event("workout-set-outbox-change"));
    return entry.ownerId;
  });
  await expect(
    page.getByRole("button", { name: "Open sets waiting to save" })
  ).toContainText("Sets need attention");

  await context.setOffline(false);
  await page.goto("/settings");
  let signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await waitForReactHandler(signOut);
  await signOut.click();
  await expect(
    page.getByRole("heading", {
      name: "Before you sign out",
      exact: true,
    })
  ).toBeVisible();
  await expect(
    page.getByText("Workout sets: 1 copy needing attention.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Stay signed in", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);

  // Finish requests are separate from the disposable queue entries.
  const sessionId = crypto.randomUUID();
  const finishKey = `workout-tracker:finish-recovery:v2:${originalOwnerId}:${sessionId}`;
  const finishNote = "Synthetic private Finish details";
  const raw = JSON.stringify({
    version: 2, sessionId, note: finishNote, durationDecision: { basis: "interruption_unknown" },
  });
  await page.evaluate(({ finishKey, raw }) => localStorage.setItem(finishKey, raw), { finishKey, raw });
  const dialog = page.getByRole("dialog", { name: "Before you sign out", exact: true });
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(dialog).toContainText("Finish details stay on this device.");
  await expect(dialog).not.toContainText(finishNote);
  await page
    .getByRole("button", { name: "Sign out and keep copies", exact: true })
    .click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem(
          "workout-tracker:workout-set-outbox:v1"
        );
        return raw
          ? (JSON.parse(raw) as { entries: Array<{ ownerId: string }> }).entries
              .map((entry) => entry.ownerId)
          : [];
      })
    )
    .toEqual([originalOwnerId]);

  await signIn(
    page,
    "second.e2e@example.com",
    /\/setup\/profile$/
  );
  await expect(
    page.getByRole("button", { name: "Open sets waiting to save" })
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
      return raw
        ? (JSON.parse(raw) as { entries: Array<{ ownerId: string }> }).entries[0]
            ?.ownerId
        : null;
    })
  ).toBe(originalOwnerId);
  await page.goto("/settings");
  signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await waitForReactHandler(signOut);
  await signOut.click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(
    page.getByRole("heading", {
      name: "Before you sign out",
      exact: true,
    })
  ).toHaveCount(0);

  await signIn(page);
  await page.evaluate(() => {
    const workoutRaw = localStorage.getItem(
      "workout-tracker:workout-set-outbox:v1"
    );
    const ownerId = workoutRaw
      ? (JSON.parse(workoutRaw) as { entries: Array<{ ownerId: string }> })
          .entries[0]?.ownerId
      : null;
    if (!ownerId) throw new Error("Expected the retained workout owner.");
    localStorage.setItem(
      "workout-tracker:live-coach-outbox:v1",
      JSON.stringify({
        version: 1,
        entries: [
          {
            clientKey: crypto.randomUUID(),
            ownerId,
            sessionId: crypto.randomUUID(),
            sessionExerciseId: null,
            exerciseName: null,
            completedSetId: null,
            messageKind: "question",
            inputMode: "text",
            content: "Retained Coach question",
            activeRestTimerSeconds: null,
            createdAtISO: new Date().toISOString(),
            status: "needs_attention",
            attemptCount: 1,
            nextAttemptAtISO: null,
            lastAttemptAtISO: new Date().toISOString(),
            lastError: "E2E-held Coach copy",
          },
        ],
      })
    );
    window.dispatchEvent(new Event("live-coach-outbox-change"));
  });
  const attentionButton = page.getByRole("button", {
    name: "Open sets waiting to save",
  });
  await expect(attentionButton).toContainText("Sets need attention");
  await attentionButton.click();
  await expect(page.getByText("E2E-held device copy", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/settings");
  signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await waitForReactHandler(signOut);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => { document.documentElement.dataset.fontSize = "extra-large"; });
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth + 1,
  )).toBe(true);
  await signOut.scrollIntoViewIfNeeded();
  await expect.poll(() => signOut.evaluate(button => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("reachable-sign-out.png"), animations: "disabled" });
  await signOut.click();
  await expect(dialog).toContainText("Finish details stay on this device.");
  await expect.poll(() => dialog.evaluate(el => el.scrollTop)).toBe(0);
  await expect(dialog).toContainText("Only the listed copies can be discarded.");
  await expect(dialog).not.toContainText(finishNote);
  await expectMinimumWorkoutTouchTargets(dialog);
  await expect.poll(() => dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return element.scrollWidth <= element.clientWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight;
  })).toBe(true);
  await page
    .getByRole("button", {
      name: "Discard listed copies and sign out",
      exact: true,
    })
    .click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem(
          "workout-tracker:workout-set-outbox:v1"
        );
        return raw
          ? (JSON.parse(raw) as { entries: unknown[] }).entries.length
          : 0;
      })
    )
    .toBe(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem(
          "workout-tracker:live-coach-outbox:v1"
        );
        return raw
          ? (JSON.parse(raw) as { entries: unknown[] }).entries.length
          : 0;
      })
    )
    .toBe(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), finishKey)).toBe(raw);

  // A Finish copy alone still warrants a warning, with no discard option.
  await signIn(page);
  await page.goto("/settings");
  await waitForReactHandler(signOut);
  await signOut.click();
  await expect(dialog).toContainText("Resume the workout from Today or check the saved workout in History.");
  await expect(dialog).not.toContainText(finishNote);
  await expect(dialog.getByRole("list")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /Discard/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Sign out and keep copies", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(await page.evaluate((key) => localStorage.getItem(key), finishKey)).toBe(raw);
});

test("keyboard review locates each of two failed sets on the same exercise", async ({ page, context }) => {
  test.setTimeout(120_000);
  await signInAndStartWorkout(page);
  const card = page.getByTestId("current-exercise-card");
  const log = page.getByTestId("active-log-set");
  await context.setOffline(true);
  for (const load of ["95", "100"]) {
    await card.getByLabel("Total load").fill(load);
    await card.getByRole("textbox", { name: "Reps", exact: true }).fill("8");
    await log.click();
    await dismissRestCockpit(page);
    await expect(log).toBeEnabled();
  }
  const keys = await page.evaluate(() => {
    const key = "workout-tracker:workout-set-outbox:v1";
    const queue = JSON.parse(localStorage.getItem(key) ?? "{}") as {
      entries: Array<{ clientKey: string; status: string; attemptCount: number;
        lastAttemptAtISO: string; nextAttemptAtISO: string | null; lastError: string }>;
    };
    for (const entry of queue.entries) {
      entry.status = "needs_attention";
      entry.attemptCount = 1;
      entry.lastAttemptAtISO = new Date().toISOString();
      entry.nextAttemptAtISO = null;
      entry.lastError = "Check this retained copy.";
    }
    localStorage.setItem(key, JSON.stringify(queue));
    window.dispatchEvent(new Event("workout-set-outbox-change"));
    return queue.entries.map((entry) => entry.clientKey);
  });
  expect(keys).toHaveLength(2);
  const recovery = page.getByTestId("workout-recovery-status");
  await expect(recovery.getByRole("button")).toHaveCount(2);
  for (const index of [1, 0]) {
    const review = recovery.getByRole("button", { name: new RegExp("Set " + (index + 1) + " failed") });
    await review.focus();
    await page.keyboard.press("Enter");
    const target = page.locator("#retained-set-" + keys[index]);
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    await expect.poll(() => target.evaluate((row) => {
      const top = document.querySelector('[data-testid="active-workout-sticky-summary"]')
        ?.getBoundingClientRect().bottom ?? 0;
      const bottom = document.querySelector('[aria-label="Device save status"]')
        ?.getBoundingClientRect().top ?? window.innerHeight;
      const bounds = row.getBoundingClientRect();
      return bounds.top >= top - 1 &&
        (bounds.height > bottom - top - 20 || bounds.bottom <= bottom + 1);
    })).toBe(true);
  }
  await context.setOffline(false);
  await page.getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  await confirmActiveWorkoutDiscard(page);
  await expect(page).toHaveURL(/\/today$/);
  workoutMayBeActive = false;
});

test("opens failed-set recovery from Settings at 145 percent on iPhone WebKit", async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", {
      configurable: true,
      value: true,
    });
  });
  await signInAndStartWorkout(page);
  const sessionPath = new URL(page.url()).pathname;
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  await page.goto(sessionPath);
  await waitForEquipmentSelectionsToSettle(page);

  const currentSet = page.getByTestId("current-exercise-card");
  const logSet = page.getByTestId("active-log-set");
  await waitForReactHandler(logSet);
  const totalLoad = currentSet.getByLabel("Total load");
  const reps = currentSet.getByRole("textbox", { name: "Reps", exact: true });
  await waitForHydratedReactChangeHandler(totalLoad);
  await totalLoad.fill("80");
  await expect(totalLoad).toHaveValue("80");
  await waitForHydratedReactChangeHandler(reps);
  await reps.fill("10");
  await expect(reps).toHaveValue("10");
  // Malformed browser history and stale links must never replace a draft.
  await page.evaluate(() => {
    for (const fragment of ["#%E0%A4%A", "#set-entry-unknown-stale", ""]) {
      window.history.replaceState(window.history.state, "", window.location.pathname + fragment);
      window.dispatchEvent(new Event("hashchange"));
    }
  });
  await expect(totalLoad).toHaveValue("80");
  await expect(reps).toHaveValue("10");
  await currentSet.getByRole("radio", { name: /^Hard — RPE 8;/ }).check();
  await context.setOffline(true);
  await logSet.click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem(
          "workout-tracker:workout-set-outbox:v1",
        );
        if (!raw) return 0;
        const envelope = JSON.parse(raw) as { entries?: unknown[] };
        return envelope.entries?.length ?? 0;
      }),
    )
    .toBe(1);
  const recoveryStatus = page.getByTestId("workout-recovery-status");
  await expect(recoveryStatus).toContainText("Reconnect to save");
  const retained = await page.evaluate(() => {
    const key = "workout-tracker:workout-set-outbox:v1";
    const envelope = JSON.parse(localStorage.getItem(key) ?? "null") as {
      entries: Array<{
        clientKey: string;
        sessionId: string;
        sessionExerciseId: string;
        exerciseName: string;
        status: string;
        attemptCount: number;
        nextAttemptAtISO: string | null;
        lastAttemptAtISO: string | null;
        lastError: string | null;
      }>;
    } | null;
    if (!envelope?.entries[0]) {
      throw new Error("The offline workout set was not retained.");
    }
    const entry = envelope.entries[0];
    entry.status = "needs_attention";
    entry.attemptCount = 1;
    entry.nextAttemptAtISO = null;
    entry.lastAttemptAtISO = new Date().toISOString();
    entry.lastError =
      "No reviewed matching setup exists. The displayed load can be saved with setup unknown.";
    localStorage.setItem(key, JSON.stringify(envelope));
    window.dispatchEvent(new Event("workout-set-outbox-change"));
    return {
      clientKey: entry.clientKey,
      sessionId: entry.sessionId,
      sessionExerciseId: entry.sessionExerciseId,
      exerciseName: entry.exerciseName,
    };
  });

  const deviceCopy = page.locator(`#retained-set-${retained.clientKey}`);
  await recoveryStatus.getByRole("button", { name: /Review .*Set 1 failed to save/ }).click();
  await expect(deviceCopy).toBeFocused();
  await expect(deviceCopy).toBeInViewport();
  await context.setOffline(false);
  const finishTrigger = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", {
      name: /^(?:Review and finish workout|Finish workout)$/,
    });
  await finishTrigger.click();
  const finishRecovery = page.getByRole("dialog", {
    name: "Finish workout",
  });
  await expect(finishRecovery).toBeVisible();
  await expect
    .poll(() =>
      finishRecovery.evaluate(
        (dialog) =>
          dialog.getBoundingClientRect().bottom <= window.innerHeight + 1,
      ),
    )
    .toBe(true);
  await expect(finishRecovery).toContainText(
    "1 set failed to save. Your recorded attempt is still on this device.",
  );
  await finishRecovery.getByTestId("finish-workout-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await finishRecovery.getByRole("button", { name: "Review required step", exact: true }).click();
  const unsavedRecovery = finishRecovery.getByRole("region", { name: "Unsaved workout recovery" });
  await expect(unsavedRecovery).toBeFocused();
  await expect(unsavedRecovery).toBeInViewport();
  await expect(finishRecovery).toContainText(retained.exerciseName);
  await expect(finishRecovery).toContainText("Set 1");
  await expect(finishRecovery).toContainText(
    "No reviewed matching setup exists. The displayed load can be saved with setup unknown.",
  );
  await expect(finishRecovery).toContainText(
    "Workout order currently requires",
  );
  await expect(
    finishRecovery.getByRole("button", { name: "Retry save" }),
  ).toBeVisible();
  await expect(
    finishRecovery.getByRole("button", { name: "Review device copy" }),
  ).toBeVisible();
  const finishRecoveryGeometry = await finishRecovery.evaluate((dialog) => {
    const footer = dialog.querySelector<HTMLElement>(
      '[data-slot="drawer-footer"]',
    );
    const scrollRegion = dialog.querySelector<HTMLElement>(
      '[data-testid="finish-workout-scroll"]',
    );
    if (!footer || !scrollRegion) {
      throw new Error("Finish recovery regions are missing.");
    }
    const footerRect = footer.getBoundingClientRect();
    return {
      overflowY: getComputedStyle(scrollRegion).overflowY,
      footerTop: footerRect.top,
    };
  });
  expect(finishRecoveryGeometry.overflowY).toBe("auto");
  expect(finishRecoveryGeometry.footerTop).toBeGreaterThanOrEqual(0);
  await expect
    .poll(() =>
      finishRecovery.evaluate((dialog) => {
        const footer = dialog.querySelector<HTMLElement>(
          '[data-slot="drawer-footer"]',
        );
        return footer != null &&
          footer.getBoundingClientRect().bottom <= window.innerHeight + 1;
      }),
    )
    .toBe(true);
  await finishRecovery
    .getByRole("button", { name: "Review device copy" })
    .click();
  await expect(finishRecovery).toHaveCount(0);
  await expect(deviceCopy).toBeFocused();
  await expect(page).toHaveURL(
    new RegExp(`#exercise-${retained.sessionExerciseId}$`),
  );
  await expect(
    page.locator(`#exercise-${retained.sessionExerciseId}`),
  ).toBeInViewport();

  await expect
    .poll(() =>
      page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
      )
    )
    .toBeCloseTo(23.2, 4);
  const openRecovery = async (warning: Locator) => {
    if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
      await warning.tap();
      return;
    }
    await warning.click();
  };
  for (const path of ["/today", "/history", "/settings"]) {
    await page.goto(path);
    const routeWarning = page.getByRole("button", {
      name: "Open sets waiting to save",
    });
    await expect(routeWarning).toContainText("Sets need attention");
    await openRecovery(routeWarning);
    await expect(
      page.getByRole("dialog", { name: "Sets waiting to save" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  }
  const warning = page.getByRole("button", {
    name: "Open sets waiting to save",
  });
  await expect(warning).toContainText("Sets need attention");
  await openRecovery(warning);

  const recovery = page.getByRole("dialog", {
    name: "Sets waiting to save",
  });
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText(retained.exerciseName);
  await expect(recovery).toContainText("set 1");
  await expect(recovery).toContainText("80 lb × 10 reps");
  await expect(recovery).toContainText("Hard (RPE 8)");
  await expect(recovery).toContainText(
    "No reviewed matching setup exists. The displayed load can be saved with setup unknown.",
  );
  await expect(recovery.getByRole("button", { name: "Retry save" })).toBeVisible();
  await expect(recovery.getByRole("button", { name: "Discard device copy" })).toBeVisible();
  await expect(
    recovery.getByRole("link", {
      name: `Return to ${retained.exerciseName} set 1`,
    }),
  ).toHaveAttribute(
    "href",
    `/session/${retained.sessionId}#retained-set-${retained.clientKey}`,
  );
  await page.screenshot({
    path: testInfo.outputPath("failed-set-recovery-settings-145.png"),
    fullPage: true,
  });

  await recovery
    .getByRole("link", {
      name: `Return to ${retained.exerciseName} set 1`,
    })
    .click();
  await expect(page).toHaveURL(
    new RegExp(
      `/session/${retained.sessionId}#exercise-${retained.sessionExerciseId}$`,
    ),
  );
  await expect(
    page.locator(`#exercise-${retained.sessionExerciseId}`),
  ).toBeInViewport();
  await expect(deviceCopy).toBeFocused();
  await expect(deviceCopy).toBeInViewport();
  await page.goto("/settings");
  await page.reload();
  await expect(warning).toContainText("Sets need attention");
  await page.evaluate((clientKey) => {
    const key = "workout-tracker:workout-set-outbox:v1";
    const envelope = JSON.parse(localStorage.getItem(key) ?? "null") as {
      entries: Array<{ clientKey: string }>;
    };
    envelope.entries = envelope.entries.filter(
      (entry) => entry.clientKey !== clientKey,
    );
    localStorage.setItem(key, JSON.stringify(envelope));
    window.dispatchEvent(new Event("workout-set-outbox-change"));
  }, retained.clientKey);
  await page.goto(`/session/${retained.sessionId}`);
  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await confirmActiveWorkoutDiscard(page);
  await expect(page).toHaveURL(/\/today$/);
  workoutMayBeActive = false;
});

test("supports 145% app sizing throughout the narrow mobile navigation", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.setViewportSize({ width: 320, height: 700 });
  await signIn(page);
  await page.goto("/settings");

  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForReactHandler(extraLarge);
  await extraLarge.click();
  await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        preference: document.documentElement.dataset.fontSize,
        innerWidth: window.innerWidth,
      }))
    )
    .toEqual({
      preference: "extra-large",
      innerWidth: 320,
    });
  await expect
    .poll(() =>
      page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
      )
    )
    .toBeCloseTo(23.2, 4);

  const walkthrough = [
    { label: "Today", path: "/today", heading: "Today", title: "Today · Repbook", surface: "today" },
    { label: "History", path: "/history", heading: "History", title: "History · Repbook", surface: "history" },
    { label: "Coach", path: "/coach", heading: "Coach", title: "Coach · Repbook", surface: "review" },
    { label: "Program", path: "/program", heading: null, title: "Program · Repbook", surface: null },
    { label: "Settings", path: "/settings", heading: "Settings", title: "Settings · Repbook", surface: null },
  ] as const;

  for (const step of walkthrough) {
    const bottomNavigation = page.getByRole("navigation", {
      name: "Primary navigation",
    });
    const link = bottomNavigation.getByRole("link", {
      name: step.label,
      exact: true,
    });
    await expect(link).toBeVisible();
    await link.focus();
    await expect(link).toBeFocused();
    await link.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${step.path}$`));
    await expect(page).toHaveTitle(step.title);
    await expect(link).toHaveAttribute("aria-current", "page");
    if (step.surface) {
      await expect(
        page.locator(`main[data-ui-core-surface="${step.surface}"]`),
      ).toBeVisible();
    }
    const linkMetrics = await link.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        clipped: element.scrollWidth > element.clientWidth + 1,
        fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
      };
    });
    expect(linkMetrics.left).toBeGreaterThanOrEqual(0);
    expect(linkMetrics.right).toBeLessThanOrEqual(320);
    expect(linkMetrics.clipped).toBe(false);
    expect(linkMetrics.fontSize).toBeGreaterThanOrEqual(14);
    if (step.heading) {
      await expect(
        page.getByRole("heading", { name: step.heading, exact: true }).first()
      ).toBeVisible();
    } else {
      await expect(page.locator("main h1").first()).toBeVisible();
    }
    if (step.path === "/history") {
      await expect(
        page.getByRole("navigation", {
          name: "History time period",
        }),
      ).toHaveCount(0);
      await page.goto("/history?view=insights");
      const rangeNavigation = page.getByRole("navigation", {
        name: "History time period",
      });
      await expect(rangeNavigation.getByRole("link", { name: "All time" })).toBeVisible();
      await expect
        .poll(() =>
          rangeNavigation.evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1
          )
        )
        .toBe(true);
    }
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
      .toBe("extra-large");
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/today");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
        )
      )
      .toBe(true);
    await expect(
      page.getByRole("navigation", {
        name: viewport.width >= 1024 ? "Main navigation" : "Primary navigation",
      })
    ).toBeVisible();
  }

  const desktopNavigation = page.getByRole("navigation", {
    name: "Main navigation",
  });
  await expect
    .poll(() =>
      page.locator("aside").evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      )
    )
    .toBe(224);
  await expect(page.getByRole("link", { name: "Repbook home" })).toBeVisible();
  await expect(page.getByText("Plan. Train. Review.", { exact: true })).toHaveCount(0);
  await expect(desktopNavigation.getByText("Your training records", { exact: true }))
    .toHaveCount(0);
  await expect(desktopNavigation.getByText("Reviewed change", { exact: true }))
    .toHaveCount(0);
  await expect(desktopNavigation.getByText("Program intent", { exact: true }))
    .toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() =>
      page.locator("aside").evaluate(
        (element) => getComputedStyle(element).transitionProperty
      )
    )
    .toBe("none");

  const contrast = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const optionalContext = canvas.getContext("2d", {
      willReadFrequently: true,
    });
    if (!optionalContext) throw new Error("Canvas color context unavailable");
    const context = optionalContext;
    const style = getComputedStyle(document.documentElement);

    function paint(colors: string[]) {
      context.clearRect(0, 0, 1, 1);
      for (const color of colors) {
        if (!CSS.supports("color", color)) {
          throw new Error(`${color} is not a supported color`);
        }
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }

    function rgb(variable: string) {
      return paint([style.getPropertyValue(variable).trim()]);
    }

    function luminance(channels: number[]) {
      const [red, green, blue] = channels.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    }

    function channelRatio(first: number[], second: number[]) {
      const firstLuminance = luminance(first);
      const secondLuminance = luminance(second);
      return (
        (Math.max(firstLuminance, secondLuminance) + 0.05) /
        (Math.min(firstLuminance, secondLuminance) + 0.05)
      );
    }

    function ratio(first: string, second: string) {
      return channelRatio(rgb(first), rgb(second));
    }

    const sidebar = document.querySelector("aside");
    const activeLink = document.querySelector(
      'nav[aria-label="Main navigation"] a[aria-current="page"]'
    );
    const activeText = activeLink?.querySelector("span");
    if (!sidebar || !activeLink || !activeText) {
      throw new Error("Active shell contrast targets unavailable");
    }
    const sidebarColor = getComputedStyle(sidebar).backgroundColor;
    const activeSurface = getComputedStyle(activeLink).backgroundColor;
    const activeBackground = paint([sidebarColor, activeSurface]);
    const effectiveRatio = (element: Element) =>
      channelRatio(
        activeBackground,
        paint([
          sidebarColor,
          activeSurface,
          getComputedStyle(element).color,
        ])
      );

    return {
      primaryAction: ratio("--primary", "--primary-foreground"),
      supportingCopy: ratio("--muted-foreground", "--sidebar"),
      activeLabel: effectiveRatio(activeText),
    };
  });
  expect(contrast.primaryAction).toBeGreaterThanOrEqual(4.5);
  expect(contrast.supportingCopy).toBeGreaterThanOrEqual(4.5);
  expect(contrast.activeLabel).toBeGreaterThanOrEqual(4.5);

  const collapse = page.getByRole("button", { name: "Collapse sidebar" });
  await waitForReactHandler(collapse);
  await collapse.focus();
  await expect(collapse).toBeFocused();
  await collapse.press("Enter");
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Repbook home" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();

  expect(browserErrors).toEqual([]);
});

test("keeps first-time setup inside the same Repbook shell direction", async ({
  page,
}) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "second.e2e@example.com", /\/setup\/profile$/);
  await expect(page).toHaveTitle("Set up your training record · Repbook");
  await expect(
    page.getByRole("link", { name: "Repbook setup home" })
  ).toBeVisible();
  await expect(page.getByText("Record setup", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Set equipment, constraints, and Program intent.", {
      exact: true,
    })
  ).toBeVisible();

  const setupNavigation = page.getByRole("navigation", {
    name: "Setup navigation",
  });
  await expect(setupNavigation).toBeVisible();
  const profileLink = setupNavigation.getByRole("link", {
    name: "Profile",
    exact: true,
  });
  await profileLink.focus();
  await expect(profileLink).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() =>
      profileLink.evaluate(
        (element) => getComputedStyle(element).transitionProperty
      )
    )
    .toBe("none");

  await page.setViewportSize({ width: 320, height: 700 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.innerWidth === 320 &&
          document.documentElement.scrollWidth <=
            document.documentElement.clientWidth + 1
      )
    )
    .toBe(true);
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Session length" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Workouts per week" })).toBeVisible();
  const step = page.getByRole("navigation", { name: "Setup progress" })
    .getByRole("link", { name: "Profile", exact: true });
  await expect(step).toHaveAttribute("aria-current", "step");
  expect((await step.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const novice = page.getByRole("button", { name: "Novice", exact: true });
  await novice.click();
  await expect(novice).toHaveAttribute("aria-pressed", "true");
  expect(browserErrors).toEqual([]);
});
