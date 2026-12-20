import { expect, test } from "@playwright/test";
import { waitForEquipmentSelectionsToSettle, waitForHydratedServerAction } from "../helpers/react-readiness";

const routine = `Program: Practice cues
Day 1 — Mixed
Warm-up: Easy walk | load=5 minutes
Barbell Back Squat 2x5 @ 60 lb, rest 3 min
Ramp-up: Empty bar | reps=10
Dumbbell Row 2x8 @ 20 lb, rest 1 min
Barbell Bench Press 2x8 @ 50 lb, rest 2 min
Dumbbell Reverse Lunge 2x8 @ 15 lb, rest 1 min
Dumbbell Lateral Raise 2x8 @ 10 lb, rest 1 min`;
const note = "First eight days keep 2–3 RIR. Check time before exercise five. Add reps first.";

test("carries reviewed day guidance, preparation, set targets and rest into a workout", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/program/import");
  const fullImport = page.getByRole("button", { name: "Import a complete routine instead" });
  if (await fullImport.isVisible()) await fullImport.click();
  await page.getByLabel("Paste your Program").fill(routine);
  await page.getByRole("button", { name: "Parse for review" }).click();
  await page.getByText("Review day planning choices").click();
  const planning = page.getByLabel(/Mixed, planning note$/);
  await planning.fill(note);
  const exerciseNote = "Use a steady tempo. Check the last rep.";
  await page.getByLabel(/Barbell Back Squat, exercise notes$/).pressSequentially(exerciseNote);
  await page.getByLabel(/Barbell Back Squat, set 1 RIR target$/).fill("2-3");
  await page.getByLabel(/Barbell Back Squat, set 2 RIR target$/).fill("2");
  await page.getByLabel(/Dumbbell Lateral Raise, set 1 RIR target$/).fill("3");
  await page.getByRole("checkbox", { name: /Mixed: I reviewed this day/ }).check();
  await page.getByRole("checkbox", { name: /Every exercise works with my equipment/ }).check();
  await page.getByRole("button", { name: "Publish reviewed Program" }).click();
  await expect(page).toHaveURL(/\/program$/);
  await expect(page.getByRole("heading", { name: "Practice cues" })).toBeVisible();
  await expect(page.getByText(note, { exact: true })).toBeVisible();
  const cues = page.getByRole("list", { name: "Work-set cues" });
  await expect(cues.first().getByText(/RIR 2–3/)).toBeVisible();
  await expect(cues.first().getByRole("listitem")).toHaveText(["Set 1 · RIR 2–3", "Set 2 · RIR 2"]);
  await page.goto("/today");
  // Starting with the default options keeps preparation readable without
  // adding check-offs or changing the first productive set.
  const start = page.getByRole("button", { name: "Train as planned", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
  await expect(page.getByText("Day warm-up · reference only")).toBeVisible();
  await expect(page.getByText("Easy walk · 5 minutes")).toBeVisible();
  const current = page.getByTestId("current-exercise-card");
  await expect(current.getByText("Lift warm-up · reference only")).toBeVisible();
  await expect(current.getByText("Empty bar · 10 reps")).toBeVisible();
  await expect(current).toContainText(exerciseNote);
  await expect(current.getByText(/Set 1 cue · RIR 2–3/)).toBeVisible();
  await expect(page.locator('[id^="warmup-occurrence-"]')).toHaveCount(0);
  await page.getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ }).click();
  await page.getByRole("button", { name: "Discard workout", exact: true }).click();
  await page.getByRole("button", { name: "Confirm discard", exact: true }).click();
  await expect(start).toBeVisible();
  await page.locator("summary").filter({ hasText: "Workout options" }).click();
  await page.getByRole("checkbox", { name: /Include programmed warm-ups/ }).check();
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  await waitForEquipmentSelectionsToSettle(page);
  const guidance = page.getByRole("region", { name: "Day guidance", exact: true });
  await expect(guidance).toContainText(note);
  await expect(guidance).toBeVisible();
  await page.locator("#workout-warmup").getByRole("checkbox", { name: "Mark Easy walk complete" }).press("Enter");
  await page.getByRole("region", { name: "Warm-up for Barbell Back Squat" }).getByRole("checkbox", { name: "Mark Empty bar complete" }).press("Enter");
  await expect(page.getByText(/warm-up · reference only/)).toHaveCount(0);
  await expect(current.getByTestId("current-set-entry")).toContainText("Set 1");
  await expect(current.getByText(/Set 1 cue · RIR 2–3/)).toBeVisible();
  await current.getByLabel("Total load").fill("60");
  await current.getByRole("textbox", { name: "Reps", exact: true }).fill("5");
  await page.getByTestId("active-log-set").click();
  const rest = page.getByRole("region", { name: "Rest timer" });
  await expect(rest).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("workout-tracker:rest-timer:v1") ?? "null")?.totalSec)).toBe(180);
  await expect(current.getByTestId("active-set-ledger").locator('[data-set-row-state="saved"]')).toHaveCount(1);
  await rest.getByRole("button", { name: "End rest", exact: true }).click();
  await expect(current.getByText(/Set 2 cue · RIR 2$/)).toBeVisible();

  // The timing checkpoint stays advisory. The last exercise remains available.
  await page.getByRole("button", { name: "Full workout", exact: true }).click();
  const cards = page.locator('section[id^="exercise-"]');
  await expect(cards).toHaveCount(5);
  const fifth = cards.nth(4);
  await expect(fifth).toContainText("Dumbbell Lateral Raise");
  await fifth.getByTestId("exercise-swipe-surface").click();
  await expect(fifth.getByText(/Set 1 cue · RIR 3$/)).toBeVisible();
  await expect(guidance).toBeVisible();

  // Leave no active workout for the other import journeys on this disposable owner.
  await page.getByRole("complementary", { name: "Workout status" })
    .getByRole("button", { name: /^(?:Review and finish workout|Finish workout)$/ })
    .click();
  await page.getByLabel("Why are you finishing this workout early?").selectOption("user_choice");
  await page.getByRole("button", { name: /^(?:Finish early|Save workout)$/ }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?finished=1$/);
});
