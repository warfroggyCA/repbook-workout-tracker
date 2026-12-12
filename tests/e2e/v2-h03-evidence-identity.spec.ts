import { expect, test, type Page } from "@playwright/test";
import {
  installNextDevelopmentRefreshControl,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";
import { observeGauntletPageErrors } from "../helpers/v2-gauntlet-a-errors";
import {
  V2_H01_HISTORY_EMAIL,
  V2_H01_HISTORY_IDS,
} from "../helpers/v2-h01-history";

async function signIn(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(V2_H01_HISTORY_EMAIL);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/settings\/setup$/);
  await page.waitForLoadState("networkidle");
}

test("shows exact, tiered, read-only exercise evidence with durable return context", async ({
  browserName,
  page,
}) => {
  await signIn(page);
  const pageErrors = observeGauntletPageErrors(page, browserName);
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method())) {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const narrow = (page.viewportSize()?.width ?? 0) <= 320;

  await page.goto(
    `/history?view=exercises&range=all&exerciseId=${V2_H01_HISTORY_IDS.performedExercise}`,
  );
  if (narrow) {
    await page.evaluate(() => {
      document.documentElement.dataset.fontSize = "extra-large";
    });
  }
  await expect(
    page.getByRole("heading", { level: 3, name: "Exercise records" }),
  ).toBeVisible();
  await expect(page.getByText(`Exact ID: ${V2_H01_HISTORY_IDS.performedExercise}`)).toBeHidden();
  await page.getByText("Exercise and import details", { exact: true }).click();
  await expect(
    page.getByText(`Exact ID: ${V2_H01_HISTORY_IDS.performedExercise}`),
  ).toBeVisible();
  await expect(
    page.getByText(
      /4 of 5 saved sets can be matched to the workout\. 0 qualify for comparison/,
    ),
  ).toBeVisible();
  await expect(page.getByText(/Reviewed hevy mapping/)).toBeVisible();
  await expect(page.getByText(/Frozen source occurrence IDs:/)).toBeVisible();
  await expect(
    page.getByText("Edited records", { exact: true }).last(),
  ).toBeVisible();
  await expect(
    page.locator("article").getByText("Older records", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Saved for reference", { exact: true }).first(),
  ).toBeVisible();
  await page.getByText(/Substitute exercise · kept separate/).first().click();
  await expect(
    page.getByText(/Planned exercise ID:/).first(),
  ).toContainText(V2_H01_HISTORY_IDS.plannedExercise);
  await page.getByText("How progress is calculated", { exact: true }).click();
  await expect(page.getByText(/exercise-history-v1/)).toBeVisible();

  await page.locator("summary").filter({ hasText: "Filter records" }).click();
  await page
    .getByRole("link", { name: "Older records", exact: true })
    .click();
  await expect(page).toHaveURL(/evidenceTier=legacy/);
  const setId = V2_H01_HISTORY_IDS.importedLegacySet;
  await page.locator(`#history-set-${setId}`)
    .getByRole("link", { name: "Source workout", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(
      `exerciseId=${V2_H01_HISTORY_IDS.performedExercise}.*evidenceTier=legacy|evidenceTier=legacy.*exerciseId=${V2_H01_HISTORY_IDS.performedExercise}`,
    ),
  );
  await expect(page).toHaveURL(new RegExp(`#performed-set-${setId}$`));
  await expect(page.locator(`#performed-set-${setId}`)).toBeInViewport();
  await page.locator("a", { hasText: "Back to history" }).click();
  await expect(page).toHaveURL(/view=exercises/);
  await expect(page).toHaveURL(/evidenceTier=legacy/);
  await expect(page).toHaveURL(new RegExp(`#history-set-${setId}$`));
  const returnedRow = page.locator(`#history-set-${setId}`);
  await expect(returnedRow).toBeInViewport();
  const range = page.getByRole("navigation", { name: "History time period" });
  await expect.poll(async () => {
    const bar = await range.boundingBox();
    const row = await returnedRow.boundingBox();
    return !!bar && !!row && row.y >= bar.y + bar.height;
  }).toBe(true);

  if (narrow) {
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  }
  // Simulate returning to a record that moved out of the chosen filter.
  await page.goto(page.url().split("#")[0] + "#history-set-" + V2_H01_HISTORY_IDS.finishedSet);
  await expect(page.getByText(/This record is outside the current list/)).toBeInViewport();
  await page.getByRole("link", { name: "Show all exercises and dates" }).click();
  await expect(page).not.toHaveURL(/exerciseId=|evidenceTier=/);
  await page.goto(`/history/${V2_H01_HISTORY_IDS.importedSession}#%FF`);
  await expect(page.getByText("Back to history", { exact: true })).toBeVisible();
  expect(mutations).toEqual([]);
  await pageErrors.expectNoUnexpected();
});
