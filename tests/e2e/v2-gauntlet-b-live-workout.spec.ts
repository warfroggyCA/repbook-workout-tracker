import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import {
  BA_WORKOUT_EMAIL,
  BA_WORKOUT_FIXTURE,
} from "../fixtures/ba-workout-contract";
import { PRODUCTION_WORKOUT_START_WARMUP } from "../fixtures/production-workout-start-contract";
import {
  openNativeDetails,
  waitForEquipmentSelectionsToSettle,
  waitForHydratedReactHandler,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import { observeGauntletPageErrors } from "../helpers/v2-gauntlet-a-errors";

async function signInAndStart(page: Page) {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(BA_WORKOUT_EMAIL);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);

  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForHydratedReactHandler(extraLarge);
  if (!(await extraLarge.isChecked())) await extraLarge.click();
  await expect.poll(() =>
    page.evaluate(() => document.documentElement.dataset.fontSize),
  ).toBe("extra-large");

  await page.goto("/today");
  await expect(page.locator('a[href="/simulation"]')).toHaveCount(0);
  await page.goto("/program");
  await expect(page.locator('a[href="/simulation"]')).toHaveCount(0);
  const warmupDetails = page.locator("details").filter({
    has: page.getByText("Warm-up", { exact: true }),
  });
  const warmupSummary = warmupDetails.locator(":scope > summary");
  await expect(warmupSummary).toContainText(/\d+ instructions?/);
  await expect(warmupDetails).not.toHaveAttribute("open", "");
  await warmupSummary.click();
  await expect(warmupDetails).toHaveAttribute("open", "");
  await expect(
    warmupDetails.getByText(
      BA_WORKOUT_FIXTURE.program.days[0].warmupNotes,
      { exact: true },
    ),
  ).toBeVisible();
  await page.goto("/today");
  const start = page.getByRole("button", {
    name: "Train as planned",
    exact: true,
  });
  await page.locator("summary").filter({ hasText: "Workout options" }).click();
  await page.getByRole("checkbox", { name: /Include programmed warm-ups/ }).check();
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
  // This journey exercises completed and future cards throughout the full workout.
  const overview = page.getByRole("button", { name: "Full workout", exact: true });
  await waitForHydratedReactHandler(overview);
  await overview.click();
  await expect(overview).toHaveAttribute("aria-pressed", "true");
}

function exerciseCard(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}

async function expectReachableTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  await expect(async () => {
    await locator.evaluate((element) =>
      element.scrollIntoView({ behavior: "auto", block: "center", inline: "center" })
    );
    const result = await locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        height: rect.height,
        width: rect.width,
        hit: hit === element || (hit != null && element.contains(hit)),
      };
    });
    expect(result).toMatchObject({ hit: true });
    expect(result.height).toBeGreaterThanOrEqual(44);
    expect(result.width).toBeGreaterThanOrEqual(44);
  }).toPass();
}

async function expectActiveViewportBudget(
  page: Page,
  requireCompactBackInViewport = false,
) {
  const hasCompactBackControl =
    (page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) <= 440;
  await expect(
    page.getByRole("region", {
      name: "Workout progress and upcoming work",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Workout status" }),
  ).toBeVisible();
  await expect(page.getByTestId("contextual-note-trigger")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Review notes", exact: true }),
  ).toBeHidden();
  if (hasCompactBackControl) {
    await expect(
      page.getByRole("link", { name: "Back to Today", exact: true }),
    ).toBeVisible();
  }
  await expect(async () => {
    const budget = await page.evaluate(() => {
      const guidance = document.querySelector<HTMLElement>(
        'section[aria-label="Workout progress and upcoming work"]',
      );
      const dock = document.querySelector<HTMLElement>("#workout-rest-status");
      if (!guidance || !dock) {
        throw new Error("Active workout boundaries are missing.");
      }
      const guidanceRect = guidance.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const navigation = document.querySelector<HTMLElement>(
        'nav[aria-label="Primary navigation"]',
      );
      const navigationRect = navigation?.getBoundingClientRect() ?? null;
      const backControl = document.querySelector<HTMLElement>(
        'a[aria-label="Back to Today"]',
      );
      const backControlRect = backControl?.getBoundingClientRect() ?? null;
      const intrusions = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((element) =>
          element !== dock &&
          element !== navigation &&
          !element.contains(guidance) &&
          !dock.contains(element) &&
          !(navigation?.contains(element) ?? false)
        )
        .filter((element) => {
          const style = getComputedStyle(element);
          if (style.position !== "fixed" && style.position !== "sticky") {
            return false;
          }
          const rect = element.getBoundingClientRect();
          return rect.width >= window.innerWidth * 0.7 &&
            rect.bottom > guidanceRect.bottom + 1 &&
            rect.top < dockRect.top - 1;
        })
        .map((element) =>
          element.id || element.getAttribute("aria-label") || element.tagName
        );
      return {
        usableHeight: Math.max(0, dockRect.top - guidanceRect.bottom),
        dockClearsNavigation:
          navigationRect == null || navigationRect.height === 0 ||
          dockRect.bottom <= navigationRect.top + 1,
        intrusions,
        horizontalOverflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        backControlInsideViewport: backControlRect == null
          ? null
          : backControlRect.left >= 0 &&
            backControlRect.top >= 0 &&
            backControlRect.right <= window.innerWidth + 1 &&
            backControlRect.bottom <= window.innerHeight + 1,
      };
    });
    expect(budget.usableHeight).toBeGreaterThanOrEqual(280);
    expect(budget.dockClearsNavigation).toBe(true);
    expect(budget.intrusions).toEqual([]);
    expect(budget.horizontalOverflow).toBeLessThanOrEqual(1);
    if (hasCompactBackControl && requireCompactBackInViewport) {
      expect(budget.backControlInsideViewport).toBe(true);
    }
  }).toPass();
}

// WCAG 2.4.11 Focus Not Obscured: every focusable control in the workout,
// once focused, must sit entirely clear of the fixed workout dock. Focus is
// moved programmatically so the check behaves the same in every engine, and
// the viewer's focus and scroll position are restored afterwards.
async function expectFocusClearOfWorkoutDock(page: Page) {
  const result = await page.evaluate(async () => {
    const dock = document.getElementById("workout-rest-status");
    const main = document.querySelector("main");
    if (!dock || !main) return { checked: 0, obscured: ["workout dock or main missing"] };
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousScroll = window.scrollY;
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    const controls = [
      ...main.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(
      (element) =>
        !(element as HTMLButtonElement).disabled &&
        !dock.contains(element) &&
        !element.closest('[role="dialog"], [aria-hidden="true"], [inert]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility !== "hidden",
    );
    const obscured: string[] = [];
    let checked = 0;
    for (const element of controls) {
      element.focus();
      await nextFrame();
      if (document.activeElement !== element) continue;
      checked += 1;
      const target = element.getBoundingClientRect();
      const fixed = dock.getBoundingClientRect();
      const overlap =
        Math.min(target.bottom, fixed.bottom) - Math.max(target.top, fixed.top);
      // Focus scrolling includes scroll margins. Large containers such as
      // the superset panel reserve space above themselves, so their complete
      // scroll area may not fit even when their border box does. They may
      // overlap the dock but must never be entirely hidden.
      const style = getComputedStyle(element);
      const scrollAreaHeight = target.height +
        (Number.parseFloat(style.scrollMarginTop) || 0) +
        (Number.parseFloat(style.scrollMarginBottom) || 0);
      const fitsAboveDock = scrollAreaHeight <= fixed.top;
      const entirelyHidden = overlap >= target.height - 0.5;
      if ((fitsAboveDock && overlap > 0.5) || entirelyHidden) {
        const name = (element.getAttribute("aria-label") ?? element.textContent ?? "")
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 60);
        obscured.push(`${name} (${Math.round(overlap)}px under the dock)`);
      }
    }
    previousFocus?.focus({ preventScroll: true });
    window.scrollTo({ top: previousScroll, behavior: "instant" });
    return { checked, obscured };
  });
  expect(result.checked).toBeGreaterThan(0);
  expect(result.obscured).toEqual([]);
}

async function dismissRest(page: Page) {
  const status = page.getByRole("complementary", { name: "Workout status" });
  const rest = status.getByTestId("rest-cockpit");
  const end = rest.getByRole("button", { name: "End rest", exact: true });
  await expect(end).toBeVisible();
  await expectActiveViewportBudget(page);
  await expectFocusClearOfWorkoutDock(page);
  await end.click();
  await expect(rest).toContainText("Rest ended");
  await expectActiveViewportBudget(page);
  await expect(rest).toHaveCount(0, { timeout: 5_000 });
}

async function openMoreForExercise(card: Locator) {
  const details = card.locator("details", { hasText: "More for this exercise" });
  await openNativeDetails(details);
}

async function skipForEquipment(card: Locator, page: Page) {
  await openMoreForExercise(card);
  await card
    .getByTestId("active-exercise-details")
    .getByRole("button", { name: "Skip exercise", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Skip exercise — why?" });
  await dialog
    .getByRole("button", {
      name: "Equipment unavailable or incompatible",
      exact: true,
    })
    .click();
  await expect(card.getByRole("status")).toContainText("Exercise skipped");
}

test("keeps the full live workout usable through warm-up, skip, replace, continue, and finish", async ({
  browserName,
  page,
}) => {
  const pageErrors = observeGauntletPageErrors(page, browserName, [
    /500|Internal Server Error|Failed to load resource/i,
  ]);
  await signInAndStart(page);
  if ((page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) <= 440) {
    const workoutExit = page.getByRole("link", {
      name: "Back to Today",
      exact: true,
    });
    await expect(workoutExit).toHaveCount(1);
    await expect(workoutExit).toBeVisible();
  }

  const warmup = page.getByRole("region", { name: "Warm-up for Barbell Back Squat", exact: true });
  await expect(warmup).toBeVisible();
  expect(await warmup.evaluate((el) => el.closest('[id^="exercise-"]') != null)).toBe(true);
  await expect(page.getByText(
    BA_WORKOUT_FIXTURE.program.days[0].warmupNotes,
    { exact: true },
  )).not.toBeVisible();
  expect(await warmup.evaluate((element) => getComputedStyle(element).position))
    .not.toMatch(/fixed|sticky/);
  // Initial reveal prioritizes the inline preparation action; the page header may be above it.
  await expectActiveViewportBudget(page);

  if ((page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) <= 320) {
    const originalViewport = page.viewportSize();
    await page
      .getByRole("complementary", { name: "Workout status" })
      .getByRole("button", { name: "Add training note", exact: true })
      .click();
    const noteDialog = page.getByRole("dialog", {
      name: "Add a training note",
    });
    await expect(noteDialog).toBeVisible();
    const observation = noteDialog.getByRole("textbox", {
      name: "Your observation",
    });
    await observation.fill("Keyboard viewport acceptance draft");
    const noteActions = noteDialog.getByRole("group", {
      name: "Note actions",
    });
    const saveNote = noteActions.getByRole("button", {
      name: "Save note",
      exact: true,
    });
    await expect(noteActions).toBeVisible();
    await page.setViewportSize({ width: 320, height: 400 });
    await expect(observation).toBeFocused();
    await expect(saveNote).toBeInViewport();
    await expectReachableTarget(saveNote);
    const closeDraft = noteActions.getByRole("button", {
      name: "Close · keep draft",
      exact: true,
    });
    await expect(closeDraft).toBeInViewport();
    await expectReachableTarget(closeDraft);
    await noteDialog.getByRole("button", { name: "Start dictation" }).scrollIntoViewIfNeeded();
    await expect(saveNote).toBeInViewport();
    await expectReachableTarget(saveNote);
    await closeDraft.scrollIntoViewIfNeeded();
    await expectReachableTarget(closeDraft);
    await closeDraft.click();
    await expect(noteDialog).toHaveCount(0);
    if (originalViewport) await page.setViewportSize(originalViewport);
    await expectActiveViewportBudget(page);
  }

  for (const [index, action] of PRODUCTION_WORKOUT_START_WARMUP.entries()) {
    const checkbox = warmup.getByRole("checkbox", {
      name: `Mark ${action.label} complete`,
      exact: true,
    });
    await expectReachableTarget(checkbox);
    await checkbox.click();
    const completedLastAction =
      index === PRODUCTION_WORKOUT_START_WARMUP.length - 1;
    if (completedLastAction) {
      await expect(warmup.locator("summary")).toContainText(`Earlier warm-ups · ${PRODUCTION_WORKOUT_START_WARMUP.length}`);
    } else {
      const nextAction = PRODUCTION_WORKOUT_START_WARMUP[index + 1];
      await expect(
        warmup.getByRole("checkbox", {
          name: `Mark ${nextAction.label} complete`,
          exact: true,
        }),
      ).toBeVisible();
    }
  }

  expect(
    BA_WORKOUT_FIXTURE.equipment.items
      .map((item) => String(item.type))
      .includes("suspension"),
  ).toBe(false);
  let incompatible = exerciseCard(page, "Suspension Push-Up");
  if (
    (await incompatible.getByTestId("exercise-swipe-surface").getAttribute("aria-expanded")) !==
    "true"
  ) {
    await incompatible.getByTestId("exercise-swipe-surface").click();
  }
  let releaseInterruptedSkip!: () => void;
  const interruptedSkipMayFinish = new Promise<void>((resolve) => {
    releaseInterruptedSkip = resolve;
  });
  let confirmInterruptedSkipSettled!: () => void;
  const interruptedSkipSettled = new Promise<void>((resolve) => {
    confirmInterruptedSkipSettled = resolve;
  });
  let confirmInterruptedSkipTransportSettled!: () => void;
  const interruptedSkipTransportSettled = new Promise<void>((resolve) => {
    confirmInterruptedSkipTransportSettled = resolve;
  });
  let firstInterruptedSkipRequest: Request | null = null;
  const observeInterruptedSkipTransport = (request: Request) => {
    if (request === firstInterruptedSkipRequest) {
      confirmInterruptedSkipTransportSettled();
    }
  };
  page.on("requestfailed", observeInterruptedSkipTransport);
  page.on("requestfinished", observeInterruptedSkipTransport);
  let interruptedSkipRequests = 0;
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const postData = request.postData() ?? "";
    if (
      request.method() === "POST" &&
      request.headers()["next-action"] &&
      postData.includes('"reason":"equipment_unavailable_incompatible"')
    ) {
      interruptedSkipRequests += 1;
      if (interruptedSkipRequests === 1) {
        firstInterruptedSkipRequest = request;
        await interruptedSkipMayFinish;
        try {
          await route.abort("failed");
        } finally {
          confirmInterruptedSkipSettled();
        }
        return;
      }
    }
    await route.continue().catch(() => undefined);
  });
  await openMoreForExercise(incompatible);
  await incompatible
    .getByTestId("active-exercise-details")
    .getByRole("button", { name: "Skip exercise", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Skip exercise — why?" })
    .getByRole("button", {
      name: "Equipment unavailable or incompatible",
      exact: true,
    })
    .click();
  await expect.poll(() => interruptedSkipRequests).toBe(1);
  const readInterruptedSkip = () => page.evaluate(() => {
    const keys = Object.keys(window.sessionStorage).filter((key) =>
      key.startsWith("workout-tracker:skip-recovery:v1:"),
    );
    if (keys.length !== 1) throw new Error("Expected one interrupted skip.");
    const key = keys[0]!;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) throw new Error("Missing interrupted skip.");
    const marker = JSON.parse(raw) as {
      exerciseId: string; reason: string; phase: string; expectedHistoryRevision: number;
    };
    return { key, marker };
  });
  const pending = await readInterruptedSkip();
  expect(pending.marker).toMatchObject({
    exerciseId: expect.any(String),
    reason: "equipment_unavailable_incompatible",
    phase: "pending",
  });
  expect(Number.isSafeInteger(pending.marker.expectedHistoryRevision)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", {
    name: "Skip exercise — why?",
  })).toHaveCount(0);
  const interruptedSessionPathname = new URL(page.url()).pathname;
  const interruptedWorkoutExit =
    (page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) <= 440
      ? page.getByRole("link", { name: "Back to Today", exact: true })
      : page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "Today", exact: true });
  await expect(interruptedWorkoutExit).toBeVisible();
  await interruptedWorkoutExit.click();
  await expect(page).toHaveURL(/\/today$/);
  releaseInterruptedSkip();
  await Promise.all([
    interruptedSkipSettled,
    interruptedSkipTransportSettled,
  ]);
  await page.context().unrouteAll({ behavior: "wait" });
  // WebKit can cancel the request before pagehide. In that ordering the
  // runner correctly records "unconfirmed" for a deliberate retry. Check
  // the real retained copy before reproducing the pending replay case.
  const retained = await readInterruptedSkip();
  expect(retained).toEqual({
    key: pending.key,
    marker: { ...pending.marker, phase: expect.stringMatching(/^(pending|unconfirmed)$/) },
  });
  await page.evaluate(({ key, marker }) => {
    window.sessionStorage.setItem(key, JSON.stringify({
      ...marker, expectedHistoryRevision: marker.expectedHistoryRevision + 10_000,
    }));
  }, pending);
  const resumeInterruptedWorkout = page.getByRole("button", {
    name: "Resume workout",
    exact: true,
  });
  await expect(resumeInterruptedWorkout).toBeVisible();
  let replayRequests = 0;
  let watchingWorkoutReads = true;
  let extraWorkoutReads = 0;
  const observeReplay = (request: Request) => {
    if (new URL(request.url()).pathname !== interruptedSessionPathname) return;
    if (request.method() === "POST" && request.headers()["next-action"] &&
        request.postData()?.includes('"reason":"equipment_unavailable_incompatible"')) {
      replayRequests++;
    }
    if (watchingWorkoutReads && replayRequests > 0 && request.method() === "GET" &&
        (request.isNavigationRequest() || request.headers()["rsc"] === "1")) extraWorkoutReads++;
  };
  page.on("request", observeReplay);
  await resumeInterruptedWorkout.click();
  await expect.poll(() => page.evaluate(() => ({
    hash: window.location.hash,
    pathname: window.location.pathname,
    search: window.location.search,
  }))).toEqual({
    hash: "",
    pathname: interruptedSessionPathname,
    search: "",
  });
  await expect.poll(() => page.evaluate(() =>
    Object.keys(window.sessionStorage).filter((key) =>
      key.startsWith("workout-tracker:skip-recovery:v1:")
    ).length
  )).toBe(1);
  incompatible = exerciseCard(page, "Suspension Push-Up");
  await expect(incompatible).toContainText("Skip was not confirmed");
  const failedSkipRecovery = page.getByRole("button", {
    name: "Resolve Suspension Push-Up",
  });
  await expectReachableTarget(failedSkipRecovery);
  await expect(failedSkipRecovery).toContainText("Review or try again");
  await expect(page.getByRole("button", { name: /^Log / })).toHaveCount(0);
  await expect(incompatible).toContainText(
    "equipment unavailable or incompatible skip",
  );
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(window.sessionStorage).find((candidate) =>
      candidate.startsWith("workout-tracker:skip-recovery:v1:")
    );
    return key == null ? null : window.sessionStorage.getItem(key);
  })).toContain('"phase":"unconfirmed"');
  expect(replayRequests).toBe(1);
  expect(extraWorkoutReads).toBe(0);
  watchingWorkoutReads = false;
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByRole("button", { name: "Full workout", exact: true })).toHaveAttribute("aria-pressed", "true");
  incompatible = exerciseCard(page, "Suspension Push-Up");
  await expect(incompatible).toContainText("Skip was not confirmed");
  await expect(incompatible).toContainText(
    "equipment unavailable or incompatible skip",
  );
  page.off("request", observeReplay);
  expect(replayRequests).toBe(1);
  await expect(page.getByRole("button", { name: /^Log / })).toHaveCount(0);
  const rehydratedFailedSkipRecovery = page.getByRole("button", {
    name: "Resolve Suspension Push-Up",
  });
  await expectReachableTarget(rehydratedFailedSkipRecovery);
  await expect(rehydratedFailedSkipRecovery).toContainText(
    "Review or try again",
  );
  await rehydratedFailedSkipRecovery.click();
  await expect(
    incompatible.getByRole("button", { name: "Try skipping again" }),
  ).toBeFocused();
  await incompatible
    .getByRole("button", { name: "Try skipping again" })
    .click();
  await page
    .getByRole("dialog", { name: "Skip exercise — why?" })
    .getByRole("button", {
      name: "Equipment unavailable or incompatible",
      exact: true,
    })
    .click();
  await expect(incompatible.getByRole("status")).toContainText(
    "Exercise skipped",
  );
  await expect(page.getByRole("button", { name: /^Log / })).toHaveCount(0);
  const resolveSkippedExercise = page.getByRole("button", {
    name: "Resolve Suspension Push-Up",
  });
  await expectReachableTarget(resolveSkippedExercise);
  await expect(resolveSkippedExercise).toContainText("Replace or continue");
  const replace = incompatible.getByRole("button", {
    name: "Replace exercise",
    exact: true,
  });
  const continueWithout = incompatible.getByRole("button", {
    name: "Keep skipped and continue",
    exact: true,
  });
  await expectReachableTarget(replace);
  await expectReachableTarget(continueWithout);
  await expectActiveViewportBudget(page);

  const finishEarly = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: "Review and finish workout", exact: true });
  await expect(finishEarly).toContainText("Review");
  await finishEarly.click();
  const earlyFinishReview = page.getByRole("dialog", {
    name: "Finish workout",
  });
  const earlyReason = earlyFinishReview.getByLabel("Why are you finishing this workout early?");
  await expect(earlyReason).toHaveValue("");
  await expect(earlyReason).toHaveAccessibleDescription(
    /Saving marks (?:1 remaining planned item|all [1-9]\d* remaining planned items) as not completed/,
  );
  await expect(earlyFinishReview.getByText(/Saving marks/)).toHaveCount(1);
  await expect(earlyFinishReview.getByRole("button", { name: "Save workout" })).toBeDisabled();
  await expect(earlyFinishReview).not.toContainText(
    "Resolve the skipped exercise",
  );
  await earlyFinishReview
    .getByRole("button", { name: "Back to workout", exact: true })
    .click();

  await continueWithout.click();
  await expect(resolveSkippedExercise).toHaveCount(0);
  await expect(
    page.getByTestId("active-log-set"),
  ).toBeVisible();
  await expect(
    exerciseCard(page, "Barbell Back Squat").getByTestId("exercise-swipe-surface"),
  ).toHaveAttribute("aria-expanded", "true");
  await expectActiveViewportBudget(page);

  const completedSquat = exerciseCard(page, "Barbell Back Squat");
  for (let setNo = 1; setNo <= 3; setNo += 1) {
    const current = page.getByTestId("current-exercise-card");
    const currentSet = current.getByTestId("current-set-entry");
    await expect(currentSet).toContainText(`Set ${setNo}`);
    const log = page.getByTestId("active-log-set");
    await expectReachableTarget(log);
    await log.click();
    await expect(page.getByRole("button", { name: "Full workout", exact: true })).toHaveAttribute("aria-pressed", "true");
    if (setNo === 3) {
      await expect(completedSquat).toContainText("3/3 planned performed");
      const completedSquatToggle = completedSquat.getByTestId("exercise-swipe-surface");
      await expect(completedSquatToggle).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await completedSquatToggle.click();
    }
    const receipt = completedSquat.getByTestId("completed-sets");
    await expect(receipt).toContainText(`Set ${setNo}`);
    await expect(receipt).toContainText("Saved");
    await dismissRest(page);
    await expectActiveViewportBudget(page);
  }

  await expect(
    exerciseCard(page, "Dumbbell Lateral Raise").getByTestId("exercise-swipe-surface"),
  ).toHaveAttribute("aria-expanded", "true");

  incompatible = exerciseCard(page, "Suspension Push-Up");
  await incompatible.getByTestId("exercise-swipe-surface").click();
  const unskip = incompatible.getByRole("button", { name: "Un-skip", exact: true });
  await unskip.click();
  await expect(unskip).toHaveCount(0);
  await openMoreForExercise(incompatible);
  await expect(
    incompatible
      .getByTestId("active-exercise-details")
      .getByRole("button", { name: "Skip exercise", exact: true }),
  ).toBeVisible();
  await skipForEquipment(incompatible, page);
  await expect(
    page.getByRole("dialog", { name: "Skip exercise — why?" }),
  ).toHaveCount(0);
  const replaceSkippedExercise = incompatible.getByRole("button", {
    name: "Replace exercise",
    exact: true,
  });
  await expect(replaceSkippedExercise).toBeEnabled();
  await expectReachableTarget(replaceSkippedExercise);
  let replacementCatalogRequests = 0;
  let releaseClosedCatalog!: () => void;
  const closedCatalogMayFinish = new Promise<void>((resolve) => {
    releaseClosedCatalog = resolve;
  });
  let releaseTimedOutCatalog!: () => void;
  const timedOutCatalogMayFinish = new Promise<void>((resolve) => {
    releaseTimedOutCatalog = resolve;
  });
  await page.route("**/api/session/exercise-options?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("mode") !== "replacement") {
      await route.continue().catch(() => undefined);
      return;
    }
    replacementCatalogRequests += 1;
    if (replacementCatalogRequests === 1) {
      await closedCatalogMayFinish;
      await route.abort("failed").catch(() => undefined);
      return;
    }
    if (replacementCatalogRequests === 2) {
      await timedOutCatalogMayFinish;
      await route.abort("failed").catch(() => undefined);
      return;
    }
    await route.continue().catch(() => undefined);
  });
  await replaceSkippedExercise.click();
  const replacementDrawer = page.getByRole("dialog", {
    name: "Replace exercise for this workout",
  });
  await expect(replacementDrawer).toContainText("Loading exercise catalog");
  await replacementDrawer
    .getByRole("button", { name: "Back to workout", exact: true })
    .click();
  await expect(replacementDrawer).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Resolve Suspension Push-Up" }),
  ).toBeVisible();
  const catalogRecoveryExit =
    (page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) <= 440
      ? page.getByRole("link", { name: "Back to Today", exact: true })
      : page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: "Today", exact: true });
  await expect(catalogRecoveryExit).toBeVisible();
  await expect(catalogRecoveryExit).toHaveAttribute("href", "/today");
  releaseClosedCatalog();
  await incompatible
    .getByRole("button", { name: "Replace exercise", exact: true })
    .click();
  await expect.poll(() => replacementCatalogRequests).toBe(2);
  await expect(replacementDrawer).toContainText("Catalog unavailable");
  const retryCatalog = replacementDrawer.getByRole("button", {
    name: "Try loading catalog again",
    exact: true,
  });
  await expectReachableTarget(retryCatalog);
  await retryCatalog.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect.poll(() => replacementCatalogRequests).toBe(3);
  const searchCatalog = replacementDrawer.getByRole("button", {
    name: "Search exercise catalog",
    exact: true,
  });
  await expect(searchCatalog).toBeVisible();
  releaseTimedOutCatalog();
  await page.unrouteAll({ behavior: "wait" });
  const equipmentBusy = replacementDrawer.getByRole("button", {
    name: "Equipment busy",
    exact: true,
  });
  await expect(equipmentBusy).toBeEnabled();
  await equipmentBusy.click();
  await searchCatalog.click();
  const picker = page.getByRole("dialog", { name: "Replace exercise", exact: true });
  await picker.getByLabel("Search exercise library").fill("Push-Up");
  await picker
    .getByRole("button", { name: "View details for Push-Up", exact: true })
    .click();
  await picker
    .getByRole("button", { name: "Replace in this workout", exact: true })
    .click();

  const replacement = exerciseCard(page, "Push-Up");
  await expect(replacement).toContainText("instead of Suspension Push-Up");
  await expect(replacement).not.toContainText("Exercise skipped");
  await expectActiveViewportBudget(page);

  const replacementSet = replacement.getByTestId("current-set-entry");
  await expect(replacementSet).toContainText("Set 1");
  const logReplacement = page.getByTestId("active-log-set");
  await expectReachableTarget(logReplacement);
  await logReplacement.click();
  await expect(replacement.getByTestId("completed-sets"))
    .toContainText("1 completed");
  await expect(
    page.getByRole("complementary", { name: "Workout status" })
      .getByRole("button", { name: "End rest", exact: true }),
  ).toBeVisible();
  await expectActiveViewportBudget(page);

  const finish = page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ });
  await expectReachableTarget(finish);
  await finish.click();
  const finishDialog = page.getByRole("dialog", { name: "Finish workout" });
  await expect(finishDialog).toBeVisible();
  await expect
    .poll(() =>
      finishDialog.evaluate(
        (dialog) =>
          dialog.getBoundingClientRect().bottom <= window.innerHeight + 1,
      ),
    )
    .toBe(true);
  const finishGeometry = await finishDialog.evaluate((dialog) => {
    const scrollRegion = dialog.querySelector<HTMLElement>(
      '[data-testid="finish-workout-scroll"]',
    );
    const footer = dialog.querySelector<HTMLElement>(
      '[data-slot="drawer-footer"]',
    );
    if (!scrollRegion || !footer) {
      throw new Error("Finish workout scroll or action region is missing.");
    }
    const footerRect = footer.getBoundingClientRect();
    return {
      overflowY: getComputedStyle(scrollRegion).overflowY,
      footerTop: footerRect.top,
    };
  });
  expect(finishGeometry.overflowY).toBe("auto");
  expect(finishGeometry.footerTop).toBeGreaterThanOrEqual(0);
  await expect
    .poll(() =>
      finishDialog.evaluate((dialog) => {
        const footer = dialog.querySelector<HTMLElement>(
          '[data-slot="drawer-footer"]',
        );
        return footer != null &&
          footer.getBoundingClientRect().bottom <= window.innerHeight + 1;
      }),
    )
    .toBe(true);
  const save = finishDialog.getByRole("button", {
    name: /^(?:Finish early|Save workout)$/,
  });
  await finishDialog
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  await expectReachableTarget(save);
  await save.click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  await pageErrors.expectNoUnexpected();
});
