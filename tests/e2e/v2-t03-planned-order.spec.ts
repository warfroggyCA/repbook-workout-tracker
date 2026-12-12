import { expect, test, type Page } from "@playwright/test";
import {
  installNextDevelopmentRefreshControl,
  openNativeDetails,
  waitForEquipmentSelectionsToSettle,
  waitForHydratedReactHandler,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import { discardWorkout } from "../helpers/discard-workout";
import { observeGauntletPageErrors } from "../helpers/v2-gauntlet-a-errors";

async function signInAndStartDayA(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await waitForHydratedReactHandler(extraLarge);
  if (!(await extraLarge.isChecked())) await extraLarge.click();
  await expect(extraLarge).toBeChecked();
  await page.goto("/today");
  const alternateDays = page.getByTestId("alternate-program-days");
  await alternateDays.locator("summary").click();
  await alternateDays.getByRole("button", { name: /Day A — Squat/ }).click();
  const start = page.getByRole("button", { name: "Start workout", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
}

async function skipCurrentSet(page: Page) {
  const current = page.getByTestId("current-exercise-card");
  const currentEntry = current.getByTestId("current-set-entry");
  await expect(currentEntry).toHaveCount(1);
  const priorOccurrenceId = await currentEntry.getAttribute("id");
  expect(priorOccurrenceId).toMatch(/^set-entry-/);
  await openNativeDetails(current.getByTestId("active-exercise-details"));
  const skip = current.getByRole("button", {
    name: "Skip set",
    exact: true,
  });
  await expect(skip).toBeEnabled();
  const dialog = page.getByRole("dialog", { name: /^Skip set .+\?$/ });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await waitForHydratedReactHandler(skip);
    try {
      await skip.click();
      await expect(dialog).toBeVisible({ timeout: 5_000 });
      break;
    } catch (error) {
      if (await dialog.isVisible()) break;
      if (attempt === 1) throw error;
      await expect(skip).toBeEnabled({ timeout: 5_000 });
    }
  }
  await dialog.getByLabel("Reason").selectOption("time_limit_reached");
  await dialog.getByRole("button", { name: "Skip item", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => {
    const nextEntry = page
      .getByTestId("current-exercise-card")
      .getByTestId("current-set-entry");
    if ((await nextEntry.count()) !== 1) return false;
    const nextOccurrenceId = await nextEntry.getAttribute("id");
    return nextOccurrenceId != null && nextOccurrenceId !== priorOccurrenceId;
  }).toBe(true);
}

test("keeps planned work authoritative around extra-before-plan and grouped work", async ({
  browserName,
  page,
}) => {
  const pageErrors = observeGauntletPageErrors(page, browserName);
  await signInAndStartDayA(page);
  const first = page.getByRole("region", {
    name: "Barbell Back Squat",
    exact: true,
  });
  await expect(first).toContainText("Barbell Back Squat");
  await expect(first.getByTestId("current-set-entry")).toContainText("Set 1");

  await first.locator("details", {
    hasText: "Extra sets",
  }).locator(":scope > summary").click();
  const addExtra = first.getByRole("button", {
    name: "Add extra set",
    exact: true,
  });
  await expect(addExtra).toBeEnabled();
  await waitForHydratedReactHandler(addExtra);
  await addExtra.click();
  const extra = first.getByTestId("added-set-entry");
  await expect(extra).toContainText("Extra set 1 · Added to this workout");
  await expect(first.getByTestId("current-set-entry")).toContainText("Set 1");
  await extra.getByRole("button", { name: "Log set", exact: true }).click();
  await expect(first).toContainText("Saved");
  await expect(
    page.getByRole("region", { name: "Workout progress and upcoming work" }),
  ).toContainText("0/13 planned · 1 extra");
  await page.reload({ waitUntil: "networkidle" });
  await expect(first).toContainText("Extra set 1");
  const status = page.getByRole("complementary", { name: "Workout status" });
  const rest = status.getByTestId("rest-cockpit");
  const endRest = rest.getByRole("button", { name: "End rest", exact: true });
  if (await endRest.isVisible()) await endRest.click();
  await expect(rest).toHaveCount(0, { timeout: 5_000 });
  await expect(first.getByTestId("current-set-entry")).toContainText("Set 1");

  for (let index = 0; index < 9; index += 1) {
    await skipCurrentSet(page);
  }
  await expect(
    page.getByTestId("current-exercise-card").getByRole("heading", {
      name: "Dumbbell Lateral Raise",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByTestId("current-exercise-card").getByTestId("current-set-entry"),
  ).toContainText("Set 1");
  const group = page.getByTestId("active-workout-group");
  await expect(group).toContainText("Dumbbell Lateral Raise");
  await expect(group).toContainText("Up next in group: 2 of 2 · Pallof Press");
  const laterMember = page.getByRole("region", { name: "Pallof Press" });
  await expect(laterMember.getByTestId("current-set-entry")).toHaveCount(0);

  await page
    .getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  const finish = page.getByRole("dialog", { name: "Finish workout" });
  await expect(finish).toContainText("0 of 13 planned sets done");
  await expect(finish).toContainText("1 extra set performed");
  // The drawer exposes its text before its opening transition has settled.
  await expect.poll(() => finish.evaluate((drawer) =>
    !drawer.hasAttribute("data-starting-style") &&
    !drawer.getAnimations().some((animation) =>
      animation.pending || animation.playState === "running",
    ),
  )).toBe(true);
  await openNativeDetails(finish.locator("details", {
    hasText: "Optional note and fatigue",
  }));
  const fatigue = finish.getByRole("group", { name: "Overall fatigue" });
  const fatigueThree = fatigue.getByRole("button", {
    name: "3",
    exact: true,
  });
  await expect(fatigueThree).toHaveAttribute("aria-pressed", "false");
  await fatigueThree.focus();
  await fatigueThree.press("Space");
  await expect(fatigueThree).toHaveAttribute("aria-pressed", "true");
  await finish
    .getByLabel("Why are you finishing this workout early?")
    .selectOption("user_choice");
  await finish.getByRole("button", { name: /^(?:Finish early|Save workout)$/ }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
  await expect(page.getByText(/extra set 1/i).first()).toBeVisible();
  const technicalRecord = page.locator("details#technical-record");
  await expect(technicalRecord).not.toHaveAttribute("open", "");
  await technicalRecord.locator(":scope > summary").click();
  const extraLedgerItem = technicalRecord
    .locator("li")
    .filter({ hasText: /extra set 1/i })
    .first();
  await expect(extraLedgerItem).toContainText("added during workout");
  await expect(extraLedgerItem.getByText("completed", { exact: true })).toBeVisible();
  await pageErrors.expectNoUnexpected();
});

test("keeps an unfinished observation with its own set when skipping ahead", async ({
  page, browserName,
}) => {
  const pageErrors = observeGauntletPageErrors(page, browserName);
  await signInAndStartDayA(page);
  const card = page.getByRole("region", { name: "Barbell Back Squat", exact: true });
  const entry = card.getByTestId("current-set-entry");
  const details = card.getByTestId("active-exercise-details");
  const note = details.getByLabel("Set note (optional)");
  const reps = entry.getByLabel("Reps", { exact: true });
  const hard = entry.getByRole("radio", { name: /^Hard — RPE 8/ });
  await expect(entry).toContainText("Set 1");
  await reps.fill("17");
  await hard.check();
  await openNativeDetails(details);
  await details.getByRole("button", { name: "Bracing", exact: true }).click();
  await details.getByRole("button", { name: "Record pain", exact: true }).click();
  await details.getByRole("button", { name: "back", exact: true }).click();
  await details.getByRole("button", { name: "Pain severity 4" }).click();
  await details.getByLabel("Pain note (optional)").fill("Only during the first attempt");
  await note.fill("First attempt only");
  await expect(note).toHaveValue("First attempt only");
  await expect(reps).toHaveValue("17");
  await expect(hard).toBeChecked();

  await skipCurrentSet(page);
  await expect(entry).toContainText("Set 2");
  await openNativeDetails(details);
  await expect(note).toHaveValue("");
  await expect(hard).not.toBeChecked();
  await expect(reps).not.toHaveValue("17");
  await expect(details.getByRole("button", { name: "Record pain", exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "Bracing", exact: true })).toHaveAttribute("aria-pressed", "false");
  await note.fill("Second set only");
  await openNativeDetails(card.getByTestId("focused-set-history"));
  await card.getByRole("button", { name: /Undo skip · Set 1/i }).click();
  await expect(entry).toContainText("Set 1");
  await openNativeDetails(details);
  await expect(note).toHaveValue("First attempt only");
  await expect(reps).toHaveValue("17");
  await expect(hard).toBeChecked();
  await expect(details.getByLabel("Pain note (optional)")).toHaveValue("Only during the first attempt");
  await skipCurrentSet(page);
  await expect(entry).toContainText("Set 2");
  await openNativeDetails(details);
  await expect(note).toHaveValue("Second set only");
  await page.getByTestId("active-log-set").click();
  await expect(card.getByTestId("completed-sets")).toContainText("Saved");
  await page.reload({ waitUntil: "networkidle" });
  await expect(card.getByTestId("completed-sets")).toContainText("1 completed");
  await expect(card.getByTestId("completed-sets")).toContainText("Second set only");
  await expect(card.getByTestId("completed-sets")).not.toContainText(
    /First attempt only|Only during the first attempt|Pain: back|Technique: Bracing|RPE 8|Hard/,
  );
  // The next scenario shares this synthetic owner and needs a fresh start.
  await discardWorkout(page);
  await pageErrors.expectNoUnexpected();
});
