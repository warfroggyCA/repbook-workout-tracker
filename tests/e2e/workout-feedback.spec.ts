import { expect, test } from "@playwright/test";
import { openNativeDetails, waitForEquipmentSelectionsToSettle, waitForHydratedReactHandler, waitForHydratedServerAction } from "../helpers/react-readiness";

test("shared pulley, inline preparation, corrected sets and manual scrolling", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.screenshot({ path: testInfo.outputPath("one-next-today.png") });
  const quickLog = page.getByRole("button", { name: "Speak or type a quick log", exact: true });
  await quickLog.click();
  await expect(page.getByLabel("What did you do?", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  await waitForHydratedReactHandler(resume);
  await resume.click();
  await expect(page).toHaveURL(/\/session\//);
  await waitForEquipmentSelectionsToSettle(page);
  await expect(page.getByRole("button", { name: "Current set", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Full workout", exact: true }).click();
  await expect(page.getByRole("button", { name: "Full workout", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Current set", exact: true }).click();
  // Every cable exercise must see the same physical machine through its retained requirement.
  for (const name of ["Wide-Grip Lat Pulldown", "Cable Leg Curl"]) {
    await expect(page.locator(`[aria-label="Equipment setup for ${name}"]`)).toContainText("Shared plate pulley");
  }
  for (const name of ["Wide-Grip Lat Pulldown"]) {
    const warmup = page.getByRole("region", { name: `Warm-up for ${name}`, exact: true });
    await expect(warmup).toBeVisible();
    expect(await warmup.evaluate((el) => el.closest('[id^="exercise-"]') != null)).toBe(true);
    await warmup.getByRole("checkbox", { name: "Mark Easy preparation complete", exact: true }).click();
    await waitForEquipmentSelectionsToSettle(page);
  }
  await expect(page.locator('#workout-warmup [id^="warmup-occurrence-"]')).toHaveCount(0);
  const card = page.getByTestId("current-exercise-card");
  await expect(card).toContainText("Wide-Grip Lat Pulldown");
  const cue = card.locator("details").filter({ has: page.locator("summary", { hasText: "Form and safety notes" }) });
  await openNativeDetails(cue);
  await expect(cue.getByText("Keep each repetition smooth.", { exact: true })).toBeVisible();
  await cue.locator(":scope > summary").click();
  const details = card.getByTestId("active-exercise-details");
  await openNativeDetails(details);
  await expect(details.getByLabel("Set note (optional)", { exact: true })).toHaveValue("");
  await details.locator(":scope > summary").click();
  const weight = card.getByLabel("Total added plate weight", { exact: true });
  const targetExplanation = card.getByTestId("performed-load-prefill-source");
  await expect(targetExplanation).toContainText("Program target");
  await expect(card.getByTestId("last-comparable")).toContainText("No match");
  // A stray digit must be easy to correct before the set can be logged.
  await weight.fill("9135");
  await expect(weight).toHaveValue("9135");
  await expect(weight).toHaveAttribute("aria-invalid", "true");
  await expect(weight).toHaveAccessibleDescription("Enter a weight of 2,000 or less.");
  await expect(card.getByRole("button", { name: "Increase weight", exact: true })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Decrease weight", exact: true })).toBeDisabled();
  await expect(page.getByTestId("active-log-set")).toBeDisabled();
  await expect(card.locator('[data-set-row-state="saved"]')).toHaveCount(0);
  await weight.fill("50");
  await expect(weight).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("active-log-set")).toBeEnabled();
  await expect(card).toContainText("25 lb per side");
  const firstReps = card.getByLabel("Reps", { exact: true });
  const originalReps = await firstReps.inputValue();
  await firstReps.fill("101");
  await expect(firstReps).toHaveAccessibleDescription("Enter 100 reps or fewer.");
  await expect(card.getByRole("button", { name: "Increase reps", exact: true })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Decrease reps", exact: true })).toBeDisabled();
  await expect(page.getByTestId("active-log-set")).toBeDisabled();
  await firstReps.fill(originalReps);
  await expect(page.getByTestId("active-log-set")).toBeEnabled();
  await card.getByRole("button", { name: "Increase weight", exact: true }).click();
  await expect(weight).not.toHaveValue("50");
  await card.getByRole("button", { name: "Decrease weight", exact: true }).click();
  await expect(weight).toHaveValue("50");
  // Returning to the original number via the steppers is still an explicit edit.
  await weight.click();
  expect(await weight.evaluate((input: HTMLInputElement) => input.selectionStart === input.selectionEnd)).toBe(true);
  await weight.blur();
  const originalViewport = page.viewportSize()!;
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const size of ["default", "extra-large"]) {
      await page.evaluate((value) => { document.documentElement.dataset.fontSize = value; }, size);
      for (const value of ["7.5", "22.75", "112.5", "225.5", "1000"]) {
        await weight.fill(value);
        const geometry = await weight.evaluate((element) => {
          const input = element as HTMLInputElement;
          const style = getComputedStyle(input);
          const canvas = document.createElement("canvas");
          const context = canvas.getContext("2d")!;
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return {
            topPadding: parseFloat(style.paddingTop),
            fitsHeight: parseFloat(style.lineHeight) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) <= input.clientHeight + 1,
            fitsWidth: context.measureText(input.value).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= input.clientWidth + 1,
            fontSize: parseFloat(style.fontSize),
          };
        });
        expect(geometry.topPadding).toBeGreaterThanOrEqual(11);
        expect(geometry.fitsHeight).toBe(true);
        expect(geometry.fitsWidth).toBe(true);
        expect(geometry.fontSize).toBeGreaterThanOrEqual(25);
      }
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.fontSize = "default"; });
  await page.setViewportSize(originalViewport);
  await weight.fill("50");
  await page.screenshot({ path: testInfo.outputPath("one-next-focused-set.png") });
  const initialViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(targetExplanation).toContainText("Weight edited");
  expect(await targetExplanation.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe("normal");
  expect(await targetExplanation.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect.poll(async () => {
    const bounds = await page.getByTestId("active-log-set").boundingBox();
    return bounds != null && bounds.y >= 0 && bounds.y + bounds.height <= 741;
  }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("one-next-320-enlarged-text.png") });
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await page.setViewportSize(initialViewport);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByTestId("active-log-set").click();
  const dock = page.getByRole("complementary", { name: "Workout status" });
  await expect(page.getByTestId("rest-cockpit")).toBeVisible();
  await expect(card.locator('[data-set-row-state="saved"]')).toHaveCount(1);
  await openNativeDetails(card.getByTestId("focused-set-history"));
  await expect(card.getByRole("button", { name: /^Fix / }).first()).toBeVisible();
  await card.getByRole("button", { name: /^Fix / }).first().click();
  const correction = page.getByRole("dialog");
  await expect(correction).toBeVisible();
  await expect(correction.getByLabel("Set note", { exact: true })).toHaveValue("");
  await correction.getByLabel("Reps", { exact: true }).fill("9");
  await correction.getByRole("button", { name: "Save", exact: true }).click();
  await expect(correction).toHaveCount(0);
  await expect(card).toContainText("9 reps");
  // Reproduce timer focus left behind after editing, then viewport resize while browsing.
  await dock.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
  await page.evaluate(() => {
    window.dispatchEvent(new Event("touchmove"));
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  const position = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => {
    window.visualViewport?.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position);
  await page.waitForTimeout(1200); // Observe several timer/render frames, not just the first frame.
  expect(await page.evaluate(() => window.scrollY)).toBe(position);
  const dockBounds = await dock.boundingBox();
  expect(dockBounds!.y + dockBounds!.height).toBeCloseTo(page.viewportSize()!.height, 0);
  await page.screenshot({ path: testInfo.outputPath("stable-timer.png") });
  await page.reload();
  await waitForEquipmentSelectionsToSettle(page);
  await expect(page.getByTestId("current-exercise-card").getByLabel("Total added plate weight", { exact: true })).toHaveValue("50");
  for (let set = 2; set <= 3; set++) {
    await page.getByRole("button", { name: "End rest", exact: true }).click();
    const log = page.getByTestId("active-log-set");
    await expect(log).toBeEnabled();
    if (set === 2) {
      await weight.fill("150");
      const secondDetails = card.getByTestId("active-exercise-details");
      await openNativeDetails(secondDetails);
      const ownNote = secondDetails.getByLabel("Set note (optional)", { exact: true });
      await expect(ownNote).toHaveValue("");
      await ownNote.fill("Felt steady today.");
      await secondDetails.locator(":scope > summary").click();
      await page.context().setOffline(true);
      await log.click();
      await expect(page.locator('[data-set-row-state="retained_locally"], [data-set-row-state="retrying"], [data-set-row-state="failed"]')).not.toHaveCount(0);
      await page.context().setOffline(false);
      await expect.poll(() => page.locator('[data-set-row-state="saved"]').count()).toBeGreaterThanOrEqual(2);
      await openNativeDetails(card.getByTestId("focused-set-history"));
      await expect(card).toContainText("Felt steady today.");
      await page.reload();
      await waitForEquipmentSelectionsToSettle(page);
      await openNativeDetails(card.getByTestId("focused-set-history"));
      await expect(card).toContainText("Felt steady today.");
    } else {
      await weight.fill("75");
      await log.click();
    }
    await expect(page.getByTestId("rest-cockpit")).toHaveAttribute("data-rest-phase", "running");
  }
  const legWarmup = page.getByRole("region", { name: "Warm-up for Cable Leg Curl", exact: true });
  await expect(legWarmup).toBeVisible();
  await expect(legWarmup).toContainText("The countdown is rest time");
  await expect(legWarmup.getByRole("checkbox", { name: "Mark Easy preparation complete", exact: true })).toBeDisabled();
  await legWarmup.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("rest-before-inline-warmup.png") });
  await legWarmup.getByRole("button", { name: "End rest to start warm-up", exact: true }).click();
  const complete = legWarmup.getByRole("checkbox", { name: "Mark Easy preparation complete", exact: true });
  await expect(complete).toBeEnabled();
  await complete.click();
  const leg = page.getByTestId("current-exercise-card");
  await expect(leg).toContainText("Cable Leg Curl");
  await expect(leg.getByLabel("Total added plate weight", { exact: true })).toHaveValue("50");
  await expect(leg).toContainText("25 lb per side");
  await leg.getByRole("button", { name: "Increase weight", exact: true }).click();
  await expect(leg.getByLabel("Total added plate weight", { exact: true })).not.toHaveValue("50");
  await leg.getByRole("button", { name: "Decrease weight", exact: true }).click();
  await expect(leg.getByLabel("Total added plate weight", { exact: true })).toHaveValue("50");
  await page.screenshot({ path: testInfo.outputPath("inline-leg-warmup-and-plates.png") });

  // Start another copy only after verifying the first workout reached History.
  const firstId = new URL(page.url()).pathname.split("/").pop()!;
  await dock.getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await finish.getByLabel("Why are you finishing this workout early?").selectOption("user_choice");
  await finish.getByRole("button", { name: /^(?:Finish early|Save workout)$/ }).click();
  await expect(page).toHaveURL(new RegExp("/history/" + firstId));
  await expect(page.getByText(/150 lb/).first()).toBeVisible();
  await page.goto("/today");
  const start = page.getByRole("button", { name: "Train as planned", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  expect(page.url()).not.toContain(firstId);
  await waitForEquipmentSelectionsToSettle(page);
  const warmup = card.getByRole("checkbox", { name: "Mark Easy preparation complete", exact: true });
  if (await warmup.isVisible()) await warmup.click();
  const entry = card.getByTestId("current-set-entry");
  const previous = entry.getByTestId("previous-comparable-set");
  await expect(card.getByRole("heading", { name: "Wide-Grip Lat Pulldown", exact: true })).toBeVisible();
  await expect(previous).toHaveAttribute("data-comparison-state", "available");
  const plan = entry.getByTestId("current-set-target");
  const comparable = entry.getByTestId("last-comparable");
  async function expectComparison(set: number, prior: number, entered = prior) {
    await expect(entry).toContainText(`Set ${set}`);
    await expect(plan).toContainText("Plan");
    await expect(plan).toContainText("100 lb");
    await expect(comparable).toBeVisible();
    await expect(comparable).toContainText("Last comparable");
    await expect(comparable).toContainText(`${prior} lb`);
    await expect(entry.getByTestId("this-set-heading")).toHaveText("This set");
    await expect(weight).toHaveValue(String(entered));
    await expect(targetExplanation).toContainText(entered === prior ? `From set ${set} last time` : "Weight edited");
    await expect(page.getByTestId("active-log-set")).toHaveCount(1);
  }
  await expectComparison(1, 50);
  await expect(comparable).toContainText("9 reps");
  await expect(previous).not.toHaveAttribute("open");
  await page.getByTestId("active-log-set").click();
  await expect(card.locator('[data-set-row-state="saved"]')).toHaveCount(1);
  // A browser can limit history writes during rapid advance. Reject the next
  // automatic set fragment once without changing the action or rest timer.
  const historyErrors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.name === "SecurityError") historyErrors.push(error.name);
  });
  const refused = await page.evaluateHandle(() => {
    const original = history.replaceState;
    const result = { target: "" };
    history.replaceState = function (state, title, url) {
      const hash = url && new URL(url, location.href).hash;
      if (hash && hash.startsWith("#set-entry-")) {
        history.replaceState = original;
        result.target = hash;
        throw new DOMException("History update limited", "SecurityError");
      }
      return original.call(this, state, title, url);
    };
    return result;
  });
  await page.getByRole("button", { name: "End rest", exact: true }).click();
  await expectComparison(2, 150);
  const setTwo = await entry.getAttribute("id");
  expect(setTwo).toBeTruthy();
  await expect(entry).toBeFocused();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(`#${setTwo}`);
  expect(await refused.jsonValue()).toEqual({ target: `#${setTwo}` });
  await refused.dispose();
  expect(historyErrors).toEqual([]);
  await expect(previous).not.toHaveAttribute("open");
  // Verify the real handoff without scrolling the comparison into view.
  await expect.poll(async () => entry.evaluate((element) => {
    const bounds = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const top = bounds('[data-testid="active-workout-sticky-summary"]').bottom;
    const bottom = bounds('[aria-label="Workout status"]').top;
    const rows = [...element.querySelectorAll(
      '[data-testid="current-set-target"], [data-testid="last-comparable"], .active-set-measures-grid input',
    )];
    return rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return rect.top >= top - 1 && rect.bottom <= bottom + 1
        ? "visible"
        : { y: Math.round(rect.y), height: Math.round(rect.height), top, bottom };
    });
  })).toEqual(["visible", "visible", "visible", "visible"]);
  await page.screenshot({ path: testInfo.outputPath("repeat-set-two.png"), scale: "css" });
  await page.reload({ waitUntil: "networkidle" });
  await waitForEquipmentSelectionsToSettle(page);
  await expectComparison(2, 150);

  // Resume without a fragment on a short phone. A smooth form reveal followed
  // by another scroll can put both inputs above the sticky title in Safari.
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto("/today");
  await waitForHydratedReactHandler(resume);
  const reveals = await page.evaluateHandle(() => {
    const original = window.scrollBy;
    const calls: { dockReady: boolean; behavior: ScrollBehavior }[] = [];
    window.scrollBy = new Proxy(original, {
      apply(target, receiver, args) {
        if (args[0]?.top && document.querySelector('[data-testid="current-set-entry"]')) {
          calls.push({
            dockReady: !!document.getElementById("workout-rest-status"),
            behavior: args[0].behavior,
          });
        }
        return Reflect.apply(target, receiver, args);
      },
    });
    return () => {
      window.scrollBy = original;
      return calls;
    };
  });
  await resume.click();
  await expect(entry).toBeFocused();
  await expect(dock).toBeVisible();
  await expectComparison(2, 150);
  expect(await reveals.evaluate((finish) => finish())).toEqual([
    { dockReady: true, behavior: "auto" },
  ]);
  await reveals.dispose();
  const visibleInputs = () => entry.evaluate((element) => {
    const top = document.querySelector('[data-testid="active-workout-sticky-summary"]')!.getBoundingClientRect().bottom;
    const bottom = document.getElementById("workout-rest-status")!.getBoundingClientRect().top;
    return [...element.querySelectorAll(".active-set-measures-grid input")].map((input) => {
      const rect = input.getBoundingClientRect();
      return rect.top >= top - 1 && rect.bottom <= bottom + 1;
    });
  });
  expect(await visibleInputs()).toEqual([true, true]);

  // An unfragmented reload can restore the old page offset after the set
  // has received focus. Simulate that jump without a touch or a key press.
  const restoreLowerPosition = () => entry.evaluate((element) => {
    const inputs = element.querySelectorAll(".active-set-measures-grid input");
    const sticky = document.querySelector('[data-testid="active-workout-sticky-summary"]')!;
    const top = inputs[1].getBoundingClientRect().bottom - sticky.getBoundingClientRect().bottom;
    window.scrollBy({ top, behavior: "instant" });
    return inputs[0].getBoundingClientRect().bottom <= sticky.getBoundingClientRect().bottom;
  });
  await weight.focus();
  await page.reload({ waitUntil: "networkidle" });
  await expect(entry).toBeFocused();
  expect(new URL(page.url()).hash).toBe("");
  await expectComparison(2, 150);
  expect(await restoreLowerPosition()).toBe(true);
  await expect.poll(visibleInputs, { timeout: 3000 }).toEqual([true, true]);
  await expect(entry).toBeFocused();

  // On a fresh reload a deliberate scroll owns the page, even if the set
  // still has focus. Give the browser time to deliver its scroll events.
  await page.reload({ waitUntil: "networkidle" });
  await expect(entry).toBeFocused();
  await entry.dispatchEvent("wheel", { deltaY: 300 });
  expect(await restoreLowerPosition()).toBe(true);
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }));
  expect(await visibleInputs()).toEqual([false, false]);
  await page.setViewportSize(originalViewport);

  await page.getByRole("button", { name: "Full workout", exact: true }).click();
  await expectComparison(2, 150);
  // fill() replaces the whole value and would hide a tap inserting digits
  // into the suggested load. Use the actual touch path on mobile WebKit.
  const tapWeight = () => testInfo.project.use.hasTouch ? weight.tap() : weight.click();
  await tapWeight();
  await page.keyboard.type("135");
  expect(await weight.inputValue()).toBe("135");
  await expectComparison(2, 150, 135);
  const reps = entry.getByLabel("Reps", { exact: true });
  await reps.focus();
  expect(await reps.evaluate((input: HTMLInputElement) =>
    input.value.length > 0 && input.selectionStart === 0 && input.selectionEnd === input.value.length,
  )).toBe(true);
  // A second click places the caret, as does returning to a typed draft.
  await reps.click({ position: { x: 8, y: 16 } });
  expect(await reps.evaluate((input: HTMLInputElement) => input.selectionStart === input.selectionEnd)).toBe(true);
  await tapWeight();
  expect(await weight.evaluate((input: HTMLInputElement) => input.selectionStart === input.selectionEnd)).toBe(true);
  await page.getByRole("button", { name: "Current set", exact: true }).click();
  await expectComparison(2, 150, 135);
  await openNativeDetails(previous);
  await expect(previous).toContainText("Shared plate pulley");
  await expect(comparable).toContainText("150 lb");
  await previous.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("why-this-weight.png"), scale: "css" });
  await expect(previous.locator("a").first()).toHaveAttribute("href", "/history/" + firstId);
  await expect(weight).toHaveValue("135");
  await page.getByTestId("active-log-set").click();
  await expect(card.locator('[data-set-row-state="saved"]')).toHaveCount(2);
  await page.reload({ waitUntil: "networkidle" });
  await openNativeDetails(card.getByTestId("focused-set-history"));
  await expect(card.locator('[data-set-row-state="saved"]').last()).toContainText("135 lb");
  await expectComparison(3, 75);
});

test("keeps a changed machine, each stack and a combined load distinct through reload", async ({ page }, testInfo) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("second.e2e@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  await waitForHydratedReactHandler(resume);
  await resume.click();
  await expect(page).toHaveURL(/\/session\//);

  const card = page.getByTestId("current-exercise-card");
  const entry = card.getByTestId("current-set-entry");
  const weight = entry.getByRole("textbox").first();
  const reps = entry.getByLabel("Reps", { exact: true });
  const panel = card.locator('section[aria-label^="Equipment setup for "]');
  const choose = panel.getByRole("combobox", { name: /Physical setup/ });
  const apply = panel.getByRole("button", { name: /^(Choose equipment|Change setup)$/ });
  const meaning = panel.getByRole("combobox", { name: /Weight entry/ });
  const equipment = card.getByTestId("change-equipment");
  await waitForHydratedReactHandler(apply);
  await choose.selectOption({ label: "Shared plate pulley" });
  await apply.click();
  await expect(panel).toContainText("Using Shared plate pulley");
  await expect(weight).toHaveAccessibleName("Total added plate weight");
  await weight.fill("80");
  await reps.fill("7");

  let release!: () => void;
  const response = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  const session = new URL(page.url()).pathname;
  await page.route("**/session/**", async (route) => {
    const request = route.request();
    if (!held && request.method() === "POST" && request.headers()["next-action"] &&
        new URL(request.url()).pathname === session && request.postData()?.includes("equipmentItemId")) {
      held = true;
      await response;
    }
    await route.continue();
  });
  try {
    await openNativeDetails(equipment);
    await choose.selectOption({ label: "Dual stack" });
    await apply.click();
    await expect.poll(() => held).toBe(true);
    await expect(panel).toContainText("Pending Dual stack");
    await expect(page.getByRole("complementary", { name: "Workout status" })).toContainText("Check equipment");
    await expect(weight).toHaveAccessibleName("Weight on each stack");
    await expect(weight).toHaveValue("");
    await expect(entry).toContainText("80 lb before the change");
    await expect(entry.getByRole("button", { name: "Increase weight" })).toBeDisabled();
    await expect(entry).not.toContainText("per side");
    await expect(meaning).toHaveCount(0);
    await expect(reps).toHaveValue("7");
    await weight.fill("50");
  } finally {
    release();
  }
  await expect(panel).toContainText("Using Dual stack");
  await openNativeDetails(equipment);
  await expect(meaning).toHaveValue("per_stack");
  await expect(weight).toHaveValue("50");
  await meaning.selectOption("combined_stacks");
  await expect(weight).toHaveAccessibleName("Combined weight across stacks");
  await expect(weight).toHaveValue("");
  await expect(entry).toContainText("50 lb before the change");
  await weight.fill("100");
  const guidance = panel.locator('p[aria-live="polite"]').first();
  await expect(guidance).toContainText("100 lb combined · 50 lb on stack 1 + 50 lb on stack 2");
  await expect(guidance).toContainText("pulley ratio is unknown");
  const instructions = await guidance.innerText();
  await choose.selectOption({ label: "Shared plate pulley" });
  await expect(guidance).toHaveText(instructions, { useInnerText: true });
  await expect(meaning).toHaveValue("combined_stacks");
  await meaning.selectOption("per_stack");
  await expect(weight).toHaveValue("50");
  await meaning.selectOption("combined_stacks");
  await expect(weight).toHaveValue("100");
  await expect(reps).toHaveValue("7");
  await page.screenshot({ path: testInfo.outputPath("combined-weight.png") });
  const send = page.waitForRequest((request) => request.method() === "POST" &&
    !!request.headers()["next-action"] && !!request.postData()?.includes('"setNo"'));
  await page.getByTestId("active-log-set").click();
  expect((await send).postData()).toContain('"loadEntryMeaning":"combined_stacks"');
  const saved = card.locator('[data-set-row-state="saved"]');
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("100 lb × 7");
  await page.reload();
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("100 lb × 7");

  // Only the middle set has 150 lb. Neither the plan nor the last logged
  // weight can stand in for that set on the next workout.
  const endRest = page.getByRole("button", { name: "End rest", exact: true });
  const log = page.getByTestId("active-log-set");
  await endRest.click();
  await openNativeDetails(equipment);
  await meaning.selectOption("combined_stacks");
  await expect(weight).toHaveAccessibleName("Combined weight across stacks");
  await weight.fill("150");
  await reps.fill("9");
  await log.click();
  await expect(saved).toHaveCount(2);
  await expect(saved.last()).toContainText("150 lb × 9");
  await endRest.click();
  await expect(weight).toHaveAccessibleName("Combined weight across stacks");
  await weight.fill("75");
  await reps.fill("8");
  await log.click();

  const dock = page.getByRole("complementary", { name: "Workout status" });
  await expect(page.locator("#finish-workout")).toContainText("3 sets performed");
  await dock.getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await finish.getByRole("button", { name: "Save workout", exact: true }).click();
  const history = session.replace("/session/", "/history/");
  await expect(page).toHaveURL(new RegExp(history));
  await page.goto("/today");
  const start = page.getByRole("button", { name: "Train as planned", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  expect(new URL(page.url()).pathname).not.toBe(session);
  await waitForHydratedReactHandler(apply);
  await choose.selectOption({ label: "Dual stack" });
  await apply.click();
  await waitForEquipmentSelectionsToSettle(page);
  await expect(panel).toContainText("Using Dual stack");
  const plan = entry.getByTestId("current-set-target");
  const comparable = entry.getByTestId("last-comparable");
  const source = entry.getByTestId("performed-load-prefill-source");
  async function expectEachStack() {
    await expect(weight).toHaveAccessibleName("Weight on each stack");
    await expect(plan).toContainText("100 lb");
    await expect(comparable).toContainText("No match");
    await expect(weight).toHaveValue("100");
  }
  await expectEachStack();
  await log.click();
  await expect(saved).toHaveCount(1);
  await endRest.click();
  await expect(entry).toContainText("Set 2");
  await openNativeDetails(equipment);
  await expectEachStack();

  async function expectCombinedSecondSet() {
    await meaning.selectOption("combined_stacks");
    await expect(weight).toHaveAccessibleName("Combined weight across stacks");
    await expect(plan).toContainText("100 lb");
    await expect(comparable).toContainText("150 lb × 9 reps");
    await expect(weight).toHaveValue("150");
    await expect(source).toContainText("From set 2 last time");
  }
  await expectCombinedSecondSet();
  await meaning.selectOption("per_stack");
  await expectEachStack();
  await expectCombinedSecondSet();
  const up = entry.getByRole("button", { name: "Increase weight", exact: true });
  const down = entry.getByRole("button", { name: "Decrease weight", exact: true });
  await expect(entry).toContainText("One option · 75 lb on each stack");
  await expect(up).toBeEnabled();
  await expect(down).toBeEnabled();
  await weight.evaluate((input) => input.scrollIntoView({ block: "center", behavior: "instant" }));
  await page.screenshot({ path: testInfo.outputPath("dual-repeat-set-two.png"), scale: "css" });
  await up.click();
  await expect(weight).toHaveValue("175");
  await expect(entry).not.toContainText("75 lb on each stack");
  await down.click();
  await expect(weight).toHaveValue("150");
  await weight.fill("135");
  await expect(entry).toContainText("Closest totals · 125 lb or 150 lb");
  await reps.fill("10");
  await meaning.selectOption("per_stack");
  await expect(comparable).toContainText("No match");
  await expect(weight).toHaveValue("");
  await expect(reps).toHaveValue("10");
  await expect(entry).not.toContainText("Closest totals");
  await meaning.selectOption("combined_stacks");
  await expect(weight).toHaveValue("135");
  await expect(reps).toHaveValue("10");
  await expect(source).toContainText("Weight edited");
  await expect(comparable).toContainText("150 lb × 9 reps");
  await openNativeDetails(entry.getByTestId("previous-comparable-set"));
  await expect(entry.getByRole("link", { name: "View source workout" })).toHaveAttribute("href", history);

  // A performed load can start an extra set, but it is not a new target.
  await log.click();
  await expect(saved).toHaveCount(2);
  await endRest.click();
  await expect(weight).toHaveAccessibleName("Combined weight across stacks");
  await weight.fill("150");
  await reps.fill("9");
  await log.click();
  await expect(page.locator("#finish-workout")).toContainText("3 sets performed");
  const full = page.getByRole("button", { name: "Full workout", exact: true });
  await full.click();
  const pulley = page.getByRole("region", { name: "Wide-Grip Lat Pulldown", exact: true });
  await expect(full).toHaveAttribute("aria-pressed", "true");
  const toggle = pulley.getByTestId("exercise-swipe-surface");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await openNativeDetails(pulley.getByTestId("active-exercise-details"));
  const append = pulley.getByRole("button", { name: "Add extra set", exact: true });
  await waitForHydratedReactHandler(append);
  await append.click();
  const extra = pulley.getByTestId("added-set-entry");
  await expect(extra).toContainText("Extra set 1");
  await expect(extra).toContainText("Not set");
  await expect(extra.getByLabel("Combined weight across stacks", { exact: true })).toHaveValue("150");

  await page.goto("/today");
  const next = page.getByTestId("resume-up-next");
  await expect(next).toContainText("Wide-Grip Lat Pulldown · extra set 1");
  await expect(next).toContainText("Added to this workout");
  await expect(next).not.toContainText(/Plan|150 lb/);
  await next.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("extra-resume.png"), scale: "css" });
  await waitForHydratedReactHandler(resume);
  await resume.click();
  await waitForEquipmentSelectionsToSettle(page);
  await expect(extra).toContainText("Extra set 1");
  await expect(extra).toContainText("Not set");
});
