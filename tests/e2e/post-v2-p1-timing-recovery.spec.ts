import { expect, test, type Locator, type Page } from "@playwright/test";
import { BA_WORKOUT_EMAIL } from "../fixtures/ba-workout-contract";
import { waitForHydratedServerAction } from "../helpers/react-readiness";
import { observeGauntletPageErrors } from "../helpers/v2-gauntlet-a-errors";

async function expectTouchTarget(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeVisible();
  const size = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { height: rect.height, width: rect.width };
  });
  expect(size.height).toBeGreaterThanOrEqual(44);
  expect(size.width).toBeGreaterThanOrEqual(44);
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

async function signInAndStart(page: Page) {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(BA_WORKOUT_EMAIL);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  const start = page.getByRole("button", { name: "Train as planned", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
}

test("recovers a six-day interruption without rewriting source timestamps", async ({
  browserName,
  page,
}) => {
  const pageErrors = observeGauntletPageErrors(page, browserName);
  await signInAndStart(page);
  const sessionId = page.url().match(/\/session\/([0-9a-f-]+)/)?.[1];
  expect(sessionId).toBeTruthy();

  const timingWarning = page.getByTestId("active-workout-timing-warning");
  await expect(timingWarning).toContainText("Timing needs review · wall clock 6 days");
  await expect(timingWarning).toContainText("Active time is unavailable");

  await page.goto("/today");
  const recovery = page.getByTestId("today-decision");
  await expect(recovery).toContainText("Workout needs attention");
  await expect(recovery).toContainText("Timing needs review · wall clock 6 days");
  await expect(recovery).toContainText("The original start time is saved");
  const resume = recovery.getByRole("button", { name: "Resume workout", exact: true });
  const review = recovery.getByRole("button", {
    name: "Review timing & finish",
    exact: true,
  });
  const discard = recovery.getByRole("button", {
    name: "Discard this workout",
    exact: true,
  });
  await expectTouchTarget(resume);
  await expectTouchTarget(review);
  await expectTouchTarget(discard);

  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => {
    document.documentElement.dataset.fontSize = "extra-large";
  });
  await expectNoHorizontalOverflow(page);
  await expectTouchTarget(resume);
  await expectTouchTarget(review);
  await expectTouchTarget(discard);

  await page.setViewportSize({ width: 440, height: 956 });
  await page.evaluate(() => {
    document.documentElement.dataset.fontSize = "default";
  });
  await expectNoHorizontalOverflow(page);
  await expectTouchTarget(resume);
  await expectTouchTarget(review);
  await expectTouchTarget(discard);

  await page.setViewportSize({ width: 390, height: 844 });

  await review.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/session/${sessionId}\\?reviewTiming=1$`));
  const finishDialog = page.getByRole("dialog", { name: "Finish workout" });
  await expect(finishDialog).toBeVisible();
  await expect(finishDialog).toContainText("Wall clock: 6 days");
  await expect(finishDialog).toContainText("Active time unavailable");
  const save = finishDialog.getByRole("button", {
    name: /^(?:Finish early|Save workout)$/,
  });
  await expect(save).toBeDisabled();

  const enterActive = finishDialog.getByRole("radio", {
    name: /Enter active time/,
  });
  await enterActive.focus();
  await page.keyboard.press("Space");
  const activeMinutes = finishDialog.getByTestId("owner-reported-active-minutes");
  await activeMinutes.fill("60");
  await expect(finishDialog).toContainText("Active time: 60 min · owner reported");
  await finishDialog
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("interruption");
  await expectTouchTarget(save);
  await save.click();
  await expect(page).toHaveURL(new RegExp(`/history/${sessionId}\\?finished=1$`));
  await expect(page.getByText(/Active 1 hr · wall clock 6 days · owner reported/)).toBeVisible();

  const technicalRecord = page.locator("#technical-record");
  await technicalRecord.locator(":scope > summary").click();
  const correct = page.getByRole("button", {
    name: "Correct active duration",
    exact: true,
  });
  await expectTouchTarget(correct);
  await correct.click();
  const correctionDialog = page.getByRole("dialog", {
    name: "Correct active workout duration",
  });
  await expect(correctionDialog).toContainText(
    "Start and finish times stay the same",
  );
  const unknown = correctionDialog.getByRole("radio", {
    name: /Active time is unknown/,
  });
  await unknown.focus();
  await page.keyboard.press("Space");
  const saveCorrection = correctionDialog.getByRole("button", {
    name: "Save",
    exact: true,
  });
  await expectTouchTarget(saveCorrection);
  await saveCorrection.click();
  await expect(page.getByText(/Active time unavailable · wall clock 6 days/)).toBeVisible();
  await technicalRecord.locator(":scope > summary").click();
  await expect(
    technicalRecord.getByText(/original start and finish times kept/),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await pageErrors.expectNoUnexpected();
});

test("recovers an unconfirmed Finish across a timing review and a lost reply", async ({ page }) => {
  // The same six-day server fixture, viewed first while the device clock
  // still thinks this is a short workout. Only the browser clock changes.
  const later = Date.now();
  await page.clock.setFixedTime(new Date(later - 6 * 86_400_000 + 1_200_000));
  await signInAndStart(page);
  const id = page.url().split("/").pop()!;
  const dialog = page.getByRole("dialog", { name: "Finish workout" });
  const save = dialog.getByRole("button", { name: "Save workout", exact: true });
  const reason = dialog.getByLabel("Why are you finishing this workout early?");
  const details = dialog.locator("summary").filter({ hasText: "Optional note and fatigue" });
  const note = dialog.getByPlaceholder(/Session note/);
  const open = page.getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(Review and finish workout|Finish workout)$/ });
  const requestBodies: string[] = [];
  let outcome: "interrupt" | "deliver" | "lose_reply" = "interrupt";
  await page.route("**/*", async (route) => {
    const req = route.request();
    const body = req.postData() ?? "";
    if (!req.headers()["next-action"] || !body.includes('"durationDecision"')) {
      await route.continue();
      return;
    }
    requestBodies.push(body);
    if (outcome === "interrupt") return route.abort("failed");
    if (outcome === "lose_reply") {
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.headers()["x-action-redirect"]).toContain("/history/" + id);
      return route.abort("failed");
    }
    await route.continue();
  });
  const retained = () => page.evaluate((sessionId) =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith("workout-tracker:finish-recovery:v2:") && key.endsWith(":" + sessionId)
    ).map((key) => localStorage.getItem(key)), id);
  await open.click();
  await dialog.getByRole("button", { name: "I was interrupted" }).click();
  await dialog.getByRole("radio", { name: /Use wall-clock time/ }).click();
  await reason.selectOption("interruption");
  await details.click();
  await note.fill("Synthetic finish note.");
  await dialog.getByRole("button", { name: "3", exact: true }).click();
  await save.click();
  await expect(dialog).toContainText("could not be confirmed");
  const first = await retained();
  expect(first).toHaveLength(1);
  expect(JSON.parse(first[0]!)).toMatchObject({
    durationDecision: { basis: "wall_clock_no_stale_signal" },
    completionReason: "interruption", fatigue: 3, note: "Synthetic finish note.",
  });
  // A failed Finish makes the saved position misleading. Today must direct
  // the owner back to review without exposing or resending the private note.
  const today = await page.context().newPage();
  await today.goto("/today");
  const status = today.getByTestId("resume-device-work");
  await expect(status).toHaveAttribute("data-device-work", "attention");
  await expect(status).toContainText("Review your finish details");
  await expect(today.getByTestId("resume-up-next")).toHaveCount(0);
  await expect(today.getByText("Synthetic finish note.")).toHaveCount(0);
  await today.getByRole("button", { name: "Discard this workout" }).click();
  const discard = today.getByRole("dialog");
  await expect(discard).toContainText("The copy stays on this device.");
  await discard.getByRole("button", { name: "Keep workout" }).click();
  expect(await retained()).toEqual(first);
  await today.close();
  await page.clock.setFixedTime(new Date(later));
  await page.reload({ waitUntil: "networkidle" });
  await expect(dialog).toContainText("6 days");
  await expect(dialog.getByLabel("Reason on this device")).toBeDisabled();
  const reasonScope = dialog.locator("#completion-reason-scope");
  await expect(reasonScope).toHaveCount(0);
  await expect(save).toBeEnabled({ timeout: 5000 });
  outcome = "deliver";
  await save.click();
  await expect(reason).toBeEnabled();
  await expect(reasonScope).toBeVisible();
  await expect(reason).toHaveAttribute("aria-describedby", "completion-reason-scope");
  expect(requestBodies).toHaveLength(2);
  expect(JSON.parse(requestBodies[1])).toEqual(JSON.parse(requestBodies[0]));
  await expect(save).toBeDisabled();
  await expect(reason).toHaveValue("interruption");
  await expect(dialog.getByRole("radio", { name: /Active time is unknown/ })).toBeEnabled();
  await page.reload({ waitUntil: "networkidle" });
  await expect(reason).toBeEnabled();
  await expect(save).toBeDisabled();
  await details.click();
  await expect(note).toHaveValue("Synthetic finish note.");
  await expect(dialog.getByRole("button", { name: "3", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("radio", { name: /Active time is unknown/ }).check();
  await note.fill("a".repeat(2001));
  await expect(note).toHaveValue("a".repeat(2001));
  await expect(save).toBeDisabled();
  await expect(dialog).toContainText("Shorten your note by 1 character");
  await expectNoHorizontalOverflow(page);
  await expect.poll(() => note.evaluate((element) => element.clientHeight)).toBeLessThan(250);
  expect(requestBodies).toHaveLength(2);
  await note.fill("Synthetic finish note.");
  await expect(save).toBeEnabled();
  outcome = "lose_reply";
  await save.click();
  await expect(dialog).toContainText("could not be confirmed");
  expect(await retained()).toHaveLength(1);
  const savedKey = await page.evaluate((sessionId) => Object.keys(localStorage).find((key) =>
    key.startsWith("workout-tracker:finish-recovery:v2:") && key.endsWith(":" + sessionId)
  )!, id);
  await page.reload();
  await expect(page).toHaveURL(new RegExp("/history/" + id));
  await expect.poll(retained).toEqual([]);
  expect(requestBodies).toHaveLength(3);
  const savedNote = page.getByText("Synthetic finish note.", { exact: true });
  await expect(savedNote).toHaveCount(1);
  // Another tab retained a different command for the same completed workout.
  // Opening History must not treat that command as a successful save.
  const other = await page.context().newPage();
  await other.goto("/today", { waitUntil: "networkidle" });
  const alternate = JSON.stringify({ ...JSON.parse(first[0]!), note: "Other tab note" });
  await other.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: savedKey, value: alternate,
  });
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.getByText("Check your finish details", { exact: true })).toBeVisible();
  await page.getByText("Review device copy", { exact: true }).click();
  await expect(page.getByText("Other tab note", { exact: true })).toBeVisible();
  await expect(savedNote).toHaveCount(1);
  expect(await retained()).toEqual([alternate]);
  await page.getByText("Remove finish copy from this device", { exact: true }).click();
  const remove = page.getByRole("button", { name: "Permanently delete finish copy" });
  const newer = JSON.stringify({ ...JSON.parse(alternate), fatigue: 1 });
  await other.evaluate(({ key, value }) => localStorage.setItem(key, value), {
    key: savedKey, value: newer,
  });
  await remove.click();
  await expect(page.getByText(/copy changed or could not be removed/)).toBeVisible();
  expect(await retained()).toEqual([newer]);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("Remove finish copy from this device", { exact: true }).click();
  await remove.click();
  await expect.poll(retained).toEqual([]);
  await expect(savedNote).toHaveCount(1);
  expect(requestBodies).toHaveLength(3);
  await other.close();
});
