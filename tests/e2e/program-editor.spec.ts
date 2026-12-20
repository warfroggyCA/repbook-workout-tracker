import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { ProgramDocumentV3 } from "../../src/lib/program-document";
import {
  installNextDevelopmentRefreshControl,
  openNativeDetails,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";

async function signIn(page: Page) {
  await installNextDevelopmentRefreshControl(page);
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await page
    .getByPlaceholder("allowlisted email")
    .fill("owner@example.com");
  const devLogin = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(devLogin);
  await devLogin.click();
  await expect(page).toHaveURL(/\/today$/);
}

async function expectSaved(page: Page) {
  await expect(page.getByRole("status")).toContainText("All changes saved");
}

test("preserves a superset through exercise replacement, autosave, reload, and review", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  const state = await (await page.request.get("/api/program/draft")).json();
  const document: ProgramDocumentV3 = structuredClone(state.draft.document);
  const day = document.days[0];
  const groupKey = crypto.randomUUID();
  day.supersets = [{
    key: groupKey, name: "Synthetic replacement pair", structureStatus: "canonical",
    plannedRounds: 3, restBetweenMembersSec: 15, restBetweenRoundsSec: 75, restAfterRoundSec: 75,
  }];
  day.exercises.forEach((slot, index) => {
    slot.supersetKey = index < 2 ? groupKey : null;
    slot.groupMemberOrderIdx = index < 2 ? index : null;
    if (index < 2) {
      slot.sets = 3;
      slot.setNotes = [null, null, null];
      slot.intent.minimumDose = { unit: "sets", value: 1 };
      slot.intent.idealDose = { unit: "sets", value: 3 };
    }
  });
  day.intent.identity = { kind: "anchor_slots", anchorSlotLineageIds: [day.exercises[0].lineageId] };
  const seeded = await page.request.put("/api/program/draft", {
    headers: { origin: "http://127.0.0.1:3100" },
    data: { draftId: state.draft.id, expectedRevision: state.draft.revision, mutationId: crypto.randomUUID(), document },
  });
  expect(await seeded.json()).toMatchObject({ status: "saved" });
  await page.reload();
  await expectSaved(page);

  for (const [index, exerciseName] of ["Bird Dog", "Push-Up"].entries()) {
    await page.setViewportSize(index === 0 ? { width: 1180, height: 820 } : { width: 390, height: 844 });
    const before: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
    const previous = before.days[0].exercises[index];
    const card = page.locator(`[data-program-slot-lineage="${previous.lineageId}"]`);
    if (await card.locator("article").count() === 0) {
      await card.getByRole("button", { name: new RegExp(`Exercise ${index + 1} `) }).click();
    }
    await card.getByRole("button", { name: "Replace exercise", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Replace this exercise", exact: true });
    await picker.getByLabel("Search exercise library").fill(exerciseName);
    await expect(picker.getByRole("button", { name: `View details for ${exerciseName}`, exact: true })).toBeVisible();
    await picker.getByRole("button", { name: `View details for ${exerciseName}`, exact: true }).click();
    await picker.getByRole("button", { name: "Replace exercise", exact: true }).click();
    await expect(picker).not.toBeVisible();
    await expectSaved(page);
    const after: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
    const replacement = after.days[0].exercises[index];
    expect(replacement.exerciseId).not.toBe(previous.exerciseId);
    expect(replacement.lineageId).not.toBe(previous.lineageId);
    expect(replacement).toEqual({ ...previous, exerciseId: replacement.exerciseId, lineageId: replacement.lineageId });
    expect(after.days[0].supersets).toEqual(before.days[0].supersets);
    expect(after.days[0].exercises.filter((_, position) => position !== index)).toEqual(before.days[0].exercises.filter((_, position) => position !== index));
    expect(after.days[0].intent.identity.anchorSlotLineageIds).toEqual([
      index === 0 ? replacement.lineageId : before.days[0].exercises[0].lineageId,
    ]);
    await page.reload();
    await expectSaved(page);
    await expect(page.locator(`[data-program-slot-unit="${groupKey}"]`)).toHaveCount(2);
    await expect(page.locator("summary").filter({ hasText: /^Superset:/ })).toContainText("Bird Dog");
    expect((await (await page.request.get("/api/program/draft")).json()).draft.document).toEqual(after);
  }
  await assertNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("replacement-superset-mobile.png"), fullPage: true });
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Check Program", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Ready to publish" })).toBeVisible();
  expect(errors).toEqual([]);
  const latest = await (await page.request.get("/api/program/draft")).json();
  const restored = await page.request.put("/api/program/draft", {
    headers: { origin: "http://127.0.0.1:3100" },
    data: {
      draftId: latest.draft.id, expectedRevision: latest.draft.revision,
      mutationId: crypto.randomUUID(), document: state.draft.document,
    },
  });
  expect(await restored.json()).toMatchObject({ status: "saved" });
});

async function assertNoHorizontalOverflow(page: Page) {
  await page.waitForTimeout(300);
  const result = await page.evaluate(() => ({
    fontSize: document.documentElement.dataset.fontSize,
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    containers: [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .slice(0, 30)
      .map((element) => ({
        tag: element.tagName,
        text: element.textContent?.trim().slice(0, 50),
        left: Math.round(element.getBoundingClientRect().left),
        right: Math.round(element.getBoundingClientRect().right),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        className: element.className,
      })),
    offenders: [...document.querySelectorAll<HTMLElement>("body *")]
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(
        ({ rect }) =>
          rect.width > 0 &&
          (rect.left < -1 ||
            rect.right > document.documentElement.clientWidth + 1),
      )
      .slice(0, 12)
      .map(({ element, rect }) => ({
        tag: element.tagName,
        text: element.textContent?.trim().slice(0, 50),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        className: element.className,
      })),
  }));
  expect(
    result.scrollWidth,
    JSON.stringify({
      fontSize: result.fontSize,
      offenders: result.offenders,
      containers: result.containers,
    }),
  ).toBeLessThanOrEqual(result.clientWidth + 1);
}

test("keeps one exercise identity and supports normal set and picker editing", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);

  const editor = page.locator("article[aria-labelledby]").first();
  const labelId = await editor.getAttribute("aria-labelledby");
  expect(labelId).toBeTruthy();
  const exerciseName = await page.locator(`#${labelId}`).textContent();
  expect(exerciseName).toBeTruthy();
  await expect(
    editor.locator("../..").getByText(exerciseName ?? "", { exact: true }),
  ).toHaveCount(1);

  const workSets = editor.getByLabel("Work sets");
  const originalSets = await workSets.inputValue();
  await workSets.click();
  await workSets.press("Backspace");
  await expect(workSets).toHaveValue("");
  await workSets.pressSequentially(originalSets);
  await workSets.press("Tab");
  await expect(workSets).toHaveValue(originalSets);

  await workSets.click();
  await workSets.press("Backspace");
  await expect(workSets).toHaveValue("");
  await workSets.press("Tab");
  await expect(workSets).toHaveValue(originalSets);

  const changedSets = originalSets === "5" ? "6" : "5";
  await workSets.fill(changedSets);
  await workSets.press("Tab");
  await expect(workSets).toHaveValue(changedSets);

  await workSets.fill("99");
  await workSets.press("Tab");
  await expect(workSets).toHaveValue("20");

  await workSets.fill(originalSets);
  await workSets.press("Tab");
  await expect(workSets).toHaveValue(originalSets);
  await expectSaved(page);

  await editor
    .getByRole("button", { name: "Replace exercise", exact: true })
    .click();
  const picker = page.getByRole("dialog", {
    name: "Replace this exercise",
    exact: true,
  });
  await picker.getByLabel("Search exercise library").fill("Bird Dog");
  await expect(
    picker.getByRole("button", { name: "View details for Bird Dog" }),
  ).toBeVisible();
  await expect(picker.getByText("Bird Dog", { exact: true })).toHaveCount(1);
  await expect(picker.getByText("1 variant", { exact: true })).toHaveCount(0);

  await picker.getByRole("button", { name: "Clear exercise search" }).click();
  const benchPressFamily = picker.getByRole("button", {
    name: /^Bench Press \d+ variants$/,
  });
  await expect(benchPressFamily).toHaveAttribute("aria-expanded", "false");
  await benchPressFamily.click();
  await expect(benchPressFamily).toHaveAttribute("aria-expanded", "true");
  await expect(
    picker.getByRole("button", {
      name: "View details for Barbell Bench Press",
      exact: true,
    }),
  ).toBeVisible();

  await page.screenshot({
    path: testInfo.outputPath("program-editor-ipad-polish.png"),
    fullPage: true,
  });
});

test("autosaves, resolves tab conflicts, publishes v2, and restores v1 as v3", async ({
  page,
  context,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    )
      errors.push(message.text());
  });

  await signIn(page);
  await page.goto("/program/edit");
  await expect(page.getByRole("heading", { name: /^Edit / })).toBeVisible();
  const dayAdvanced = page
    .locator("details")
    .filter({ hasText: "Advanced session options" })
    .first();
  await expect(dayAdvanced).not.toHaveAttribute("open", "");
  await expectSaved(page);
  await page.screenshot({
    path: "output/playwright/phase2-evidence/before-legacy-program-editor.png",
    fullPage: true,
  });
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(async () => {
      const sidebar = await page.locator("aside").boundingBox();
      const heading = await page
        .getByRole("heading", { level: 1, name: /^Edit / })
        .boundingBox();
      return sidebar && heading
        ? heading.x - (sidebar.x + sidebar.width)
        : Number.NEGATIVE_INFINITY;
    })
    .toBeGreaterThanOrEqual(0);

  const second = await context.newPage();
  second.on("pageerror", (error) => errors.push(error.message));
  second.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    )
      errors.push(message.text());
  });
  await second.goto("/program/edit");
  await expectSaved(second);
  await page.getByLabel("Program name").fill("Versioned Strength Plan");
  await second.getByLabel("Program name").fill("Conflicting Tab Plan");
  await expect
    .poll(
      async () =>
        (await page
          .getByText("Another tab has a newer server draft", { exact: true })
          .count()) +
        (await second
          .getByText("Another tab has a newer server draft", { exact: true })
          .count()),
    )
    .toBeGreaterThan(0);
  const conflicted = (await page
    .getByText("Another tab has a newer server draft", { exact: true })
    .count())
    ? page
    : second;
  await conflicted
    .getByRole("button", { name: "Load server draft", exact: true })
    .click();
  await expectSaved(conflicted);
  await second.close();
  await page.reload();
  await expectSaved(page);

  await context.setOffline(true);
  await page
    .getByLabel("Program name")
    .fill("Versioned Strength Plan — offline recovery");
  await expect(page.getByRole("status")).toContainText("offline", {
    ignoreCase: true,
  });
  await context.setOffline(false);
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expectSaved(page);
  await page.reload();
  await expect(page.getByLabel("Program name")).toHaveValue(
    "Versioned Strength Plan — offline recovery",
  );
  await page.getByLabel("Program name").fill("Versioned Strength Plan");
  await expectSaved(page);
  await expect(page.getByLabel("Program name")).toHaveValue(
    "Versioned Strength Plan",
  );

  await dayAdvanced.locator("summary").click();
  await page.getByLabel("Day name").first().fill("Foundation Day");
  await page.getByLabel("Main goal").selectOption("hypertrophy");
  await page
    .getByLabel("Fatigue preference (saved context)")
    .selectOption("low");
  await page.getByLabel("Usual time — minimum").fill("0");
  await expect(page.getByLabel("Usual time — minimum")).toHaveValue("0");
  await page.getByLabel("Usual time — maximum").fill("999");
  await expect(page.getByLabel("Usual time — maximum")).toHaveValue("999");
  await page.getByLabel("Shortest useful session").fill("999");
  await expect(page.getByLabel("Shortest useful session")).toHaveValue("999");
  await page.getByLabel("Usual time — minimum").fill("40");
  await page.getByLabel("Usual time — maximum").fill("60");
  await page.getByLabel("Shortest useful session").fill("30");
  await page
    .getByLabel("Day notes")
    .first()
    .fill("Main strength and technique work.");
  await page.getByRole("textbox", { name: "Warm-up instructions (optional)" }).fill(
    "Five minutes easy cardio, shoulder circles, then two gradual ramp-up sets.",
  );
  const firstExercise = page.locator("article[aria-labelledby]").first();
  await firstExercise.getByLabel("Work sets").fill("4");
  const slotAdvanced = firstExercise
    .locator("details")
    .filter({ hasText: "Advanced session options" });
  await expect(slotAdvanced).not.toHaveAttribute("open", "");
  await slotAdvanced.locator("summary").click();
  await firstExercise.getByLabel("Minimum useful sets").fill("99");
  await expect(firstExercise.getByLabel("Minimum useful sets")).toHaveValue("4");
  await firstExercise.getByLabel("Preferred sets (saved context)").fill("0");
  await expect(firstExercise.getByLabel("Preferred sets (saved context)")).toHaveValue("4");
  await firstExercise.getByLabel("Minimum useful sets").fill("2");
  await firstExercise.getByLabel("Preferred sets (saved context)").fill("5");
  await firstExercise.getByLabel("Minimum reps").fill("6");
  await firstExercise.getByLabel("Maximum reps").fill("10");
  await firstExercise.getByLabel("Minutes").selectOption("2");
  await firstExercise.getByLabel("Seconds").selectOption("0");
  await firstExercise.getByLabel("Target load").fill("80");
  await firstExercise.getByLabel("Load unit").selectOption("kg");
  await firstExercise.getByLabel("How weight should increase").selectOption("hold");
  await firstExercise
    .getByLabel("Replacement preference (saved for later)")
    .selectOption("exact_only");
  await firstExercise
    .getByLabel("Omission preference (saved for later)")
    .selectOption("never");
  await firstExercise
    .getByLabel("Exercise notes")
    .fill("Pause briefly and keep the brace steady.");
  await expect(firstExercise.getByLabel("Move to another day")).toHaveCount(0);
  await expect(firstExercise.getByLabel("Warm-up notes")).toHaveCount(0);
  await firstExercise.getByText(/Work-set cues and RIR targets/).click();
  await firstExercise.getByLabel("Set 1 cue").fill("RIR 2–3");
  await firstExercise.getByLabel("Set 2 cue").fill("Pause at the top.");
  await expectSaved(page);
  await page.reload();
  await dayAdvanced.locator("summary").click();
  await expect(page.getByLabel("Main goal")).toHaveValue("hypertrophy");
  await expect(page.getByLabel("Usual time — minimum")).toHaveValue("40");
  await expect(page.getByLabel("Usual time — maximum")).toHaveValue("60");
  await expect(page.getByLabel("Shortest useful session")).toHaveValue("30");
  await slotAdvanced.locator("summary").click();
  await firstExercise.getByText(/Work-set cues and RIR targets/).click();
  await expect(firstExercise.getByLabel("Set 1 cue")).toHaveValue("RIR 2–3");
  await expect(firstExercise.getByLabel("Set 2 cue")).toHaveValue("Pause at the top.");
  await expect(firstExercise.getByLabel("Minimum useful sets")).toHaveValue("2");
  await expect(firstExercise.getByLabel("Preferred sets (saved context)")).toHaveValue("5");

  await page
    .getByRole("button", { name: "Group exercises", exact: true })
    .first()
    .click();
  await page.getByLabel(/^Select /).nth(0).check();
  await page.getByLabel(/^Select /).nth(1).check();
  await page.getByRole("button", { name: "Make superset", exact: true }).click();
  const groupDetails = page.locator("details").filter({ hasText: "Superset:" }).first();
  await groupDetails.locator("summary").click();
  const roundRest = groupDetails.getByRole("group", { name: "Rest after each round" });
  await roundRest.getByLabel("Minutes").selectOption("1");
  await roundRest.getByLabel("Seconds").selectOption("15");
  await expectSaved(page);

  for (const fontSize of [
    { key: "compact", percent: 100 },
    { key: "default", percent: 115 },
    { key: "large", percent: 130 },
    { key: "extra-large", percent: 145 },
  ] as const) {
    await page.evaluate(({ key }) => {
      document.documentElement.dataset.fontSize = key;
    }, fontSize);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Number.parseFloat(
            getComputedStyle(document.documentElement).fontSize,
          ),
        ),
      )
      .toBeCloseTo((16 * fontSize.percent) / 100, 1);

    for (const viewport of [
      { width: 320, height: 760 },
      { width: 390, height: 844 },
      { width: 768, height: 900 },
      { width: 1440, height: 1000 },
    ]) {
      await page.setViewportSize(viewport);
      await assertNoHorizontalOverflow(page);
    }
  }

  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page
    .getByRole("button", { name: "Check Program", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Ready to publish" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Before you publish" })).toBeVisible();
  const futureChanges = page
    .getByRole("heading", { name: "What will change for future workouts" })
    .locator("../../..");
  await expect(futureChanges).toBeVisible();
  await expect(page.getByText(/exact change list for saved draft revision/i)).toBeVisible();
  await futureChanges.locator("details").first().locator("summary").click();
  await expect(page.getByText("Current Program", { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText("Future Program after publication", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page
      .locator("details")
      .filter({ hasText: /Show \d+ affected (?:exercise|exercises|day|days|item|items)/ })
      .first()
      .locator("summary"),
  ).toBeVisible();
  await expect(page.getByText(/Matching past workouts:/)).toHaveCount(0);
  await expect(
    page.getByText(/does not make the warning more or less certain/i),
  ).toHaveCount(0);
  await expect(
    page.getByText(/changes? compared with the current Program/i),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Publish future Program", exact: true })
    .click();
  await expect(
    page.getByText("Future Program published", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Version 2 is now used for workouts started from this point forward/i),
  ).toBeVisible();

  await page.goto("/program");
  await expect(page.getByRole("heading", { name: "Program checks" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "When this version was published" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "What has changed since publication",
    }),
  ).toBeVisible();
  await page.screenshot({
    path: "output/playwright/phase2-evidence/after-published-intent-preflight.png",
    fullPage: true,
  });
  await page.goto("/program/edit");

  // Applied markers belong to this draft; restoring v1 must allow the same
  // retained instruction to be reviewed against its replacement document.
  await expectSaved(page);
  const beforeRestore: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  const restoreSource = (await page.locator(`#editor-${beforeRestore.days[0].exercises[0].lineageId}-label`).textContent())!.trim();
  const retainedRequest = `Day 1\n${restoreSource}:\nReplace notes with: Keep a controlled lowering phase.`;
  await page.getByLabel("What should change?").fill(retainedRequest);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  await page.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  await expect(page.getByRole("button", { name: "Start a new request", exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Versions", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: /^v2 · Versioned Strength Plan$/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Inspect v1", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Inspect v1 · 3-Day Full Body" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close inspection", exact: true }).click();
  const v2DownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export v2", exact: true }).click();
  const v2Download = await v2DownloadPromise;
  const v2DownloadPath = testInfo.outputPath("program-v2.json");
  await v2Download.saveAs(v2DownloadPath);
  const exportedV2 = JSON.parse(await readFile(v2DownloadPath, "utf8")) as {
    schemaVersion: number;
    version: {
      documentSchemaVersion: string;
      publicationPreflight: unknown;
    };
    document: {
      schemaVersion: string;
      days: Array<{ intent: unknown; exercises: Array<{ intent: unknown }> }>;
    };
  };
  expect(exportedV2).toMatchObject({
    schemaVersion: 2,
    version: {
      documentSchemaVersion: "3",
      publicationPreflight: expect.objectContaining({
        algorithmVersion: "phase2-rule-range-v1",
      }),
    },
    document: {
      schemaVersion: "3",
      days: expect.arrayContaining([
        expect.objectContaining({
          intent: expect.objectContaining({
            primaryOutcome: "hypertrophy",
            targetDuration: { minMinutes: 40, maxMinutes: 60 },
            minimumUsefulDurationMinutes: 30,
          }),
          exercises: expect.arrayContaining([
            expect.objectContaining({
              intent: expect.objectContaining({
                role: "anchor",
                minimumDose: { unit: "sets", value: 2 },
                idealDose: { unit: "sets", value: 5 },
              }),
            }),
          ]),
        }),
      ]),
    },
  });
  await page
    .getByRole("button", { name: "Compare with current", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "v1 compared with current" }),
  ).toBeVisible();

  const exportButton = page.getByRole("button", {
    name: "Export v1",
    exact: true,
  });
  await expect(exportButton).toHaveAttribute(
    "href",
    /\/api\/program\/versions\/.+\/export/,
  );
  const downloadPromise = page.waitForEvent("download");
  await exportButton.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("workout-tracker-program-v1.json");
  const downloadPath = testInfo.outputPath("program-v1.json");
  await download.saveAs(downloadPath);
  const exported = JSON.parse(await readFile(downloadPath, "utf8")) as {
    format: string;
    version: { versionNo: number };
    document: { name: string };
  };
  expect(exported).toMatchObject({
    format: "workout-tracker-program-version",
    version: { versionNo: 1 },
    document: { name: "3-Day Full Body" },
  });
  await page
    .getByRole("button", { name: "Restore as new draft", exact: true })
    .click();
  await expect(page.getByText(/replaces the open draft/i)).toBeVisible();
  await page
    .getByRole("button", { name: "Create restore draft", exact: true })
    .click();
  await expect(
    page.getByRole("tab", { name: "Edit", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expectSaved(page);

  await expect(page.getByLabel("What should change?")).toHaveValue(retainedRequest);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  const restoredProposal = page.getByRole("region", { name: "Proposed text changes" });
  await expect(restoredProposal.getByRole("heading", { name: "Changes ready to review", exact: true })).toBeVisible();
  await expect(restoredProposal.getByRole("checkbox")).toHaveCount(1);
  await expect(restoredProposal.getByRole("button", { name: "Apply selected changes", exact: true })).toBeEnabled();
  await restoredProposal.getByRole("button", { name: "Keep current draft", exact: true }).click();

  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page
    .getByRole("button", { name: "Check Program", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Ready to publish" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Publish future Program", exact: true })
    .click();
  await expect(
    page.getByText(/Version 3 is now used for workouts started from this point forward/i),
  ).toBeVisible();
  await page.goto("/program");
  await expect(page.getByText("v3", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "3-Day Full Body", exact: true }),
  ).toBeVisible();

  expect(errors).toEqual([]);
});

test("a warm-up-only edit produces one clear review and stays reversible", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);

  const advancedOptions = page
    .locator("details")
    .filter({ hasText: "Advanced session options" });
  expect(await advancedOptions.count()).toBeGreaterThan(0);
  await expect(advancedOptions.first()).not.toHaveAttribute("open", "");
  await expect(
    page.getByText("Later calibration eligible", { exact: true }),
  ).toHaveCount(0);

  await page
    .getByRole("textbox", { name: "Warm-up instructions (optional)" })
    .fill(
      "Two minutes easy\nEight smooth push-ups\nTwo gradual ramp-up sets",
    );
  await expectSaved(page);

  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page
    .getByRole("button", {
      name: "Check Program",
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ready to publish", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/change compared with the current Program/i),
  ).toHaveCount(0);
  await expect(page.getByText(/warm-up added/i)).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Training summary" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Publish future Program", exact: true }),
  ).toBeEnabled();

  await page.getByRole("tab", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Discard draft", exact: true })
    .click();
  await expect(page).toHaveURL(/\/program$/);
});

test("full replacement creates a reviewable Program proposal without auto-publishing", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().startsWith("Failed to load resource:")
    ) {
      errors.push(message.text());
    }
  });

  await signIn(page);
  await page.goto("/program/edit");
  await expect(page.getByRole("heading", { name: /^Edit / })).toBeVisible();
  await expectSaved(page);

  const longFormPlan = [
    "Replace my Program with however many days this complete specification contains.",
    "Preserve every warm-up, ramp set, work set, rest, rep range, group, cue, optional exercise, and progression rule.",
    ...Array.from(
      { length: 120 },
      (_, index) =>
        `PLAN DETAIL ${index + 1}: Keep this explicit coaching cue attached to the appropriate day or exercise.`,
    ),
  ].join("\n");
  expect(longFormPlan.length).toBeGreaterThan(6_000);
  const prompt = page.getByLabel("What should change?");
  const oversized = "x".repeat(20_000) + "preserve this ending";
  await prompt.fill(oversized);
  await expect(prompt).toHaveValue(oversized);
  await expect(page.getByText("Shorten your request", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare and propose changes" })).toBeDisabled();
  await page.getByLabel("Create full replacement").check();
  const send = page.getByRole("button", { name: "Send to AI for a proposal", exact: true });
  await expect(send).toBeDisabled();
  await expect(prompt).toHaveValue(oversized);
  await prompt.fill(longFormPlan);
  await expect(page.getByText(/including pain thresholds and notes/)).toBeVisible();
  await send.click();
  const preview = page.getByRole("region", { name: "Proposed replacement" });
  const selection = page.getByLabel(/Select change: Replace the entire Program/);
  const apply = page.getByRole("button", { name: "Apply selected changes", exact: true });
  await expect(preview).toContainText("replaces your entire draft");
  await expect(preview.getByRole("heading", { name: /^Day 1 ·/ })).toBeVisible();
  await expect(preview.getByRole("listitem").first()).toContainText("4 sets · 5 reps");
  await expect(preview).not.toContainText("Unavailable exercise");
  await expect(selection).not.toBeChecked();
  await expect(apply).toBeDisabled();

  // A reviewed proposal cannot overwrite newer edits, even after autosave.
  await selection.check();
  const name = page.getByLabel("Program name", { exact: true });
  const editedName = "Draft changed after AI reply";
  await name.fill(editedName);
  await expectSaved(page);
  await apply.click();
  await expect(page.getByText(/Your draft or selected day changed/)).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect(name).toHaveValue(editedName);
  await expect(prompt).toHaveValue(longFormPlan);
  const saved = await (await page.request.get("/api/program/draft")).json();
  expect(saved.draft.document.name).toBe(editedName);

  await send.click();
  await expect(preview).toBeVisible();
  await expect(selection).not.toBeChecked();
  await selection.check();
  await apply.click();
  await expect(
    page.getByText("Proposal applied to the draft", { exact: true }),
  ).toBeVisible();
  await expectSaved(page);

  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page
    .getByRole("button", { name: "Check Program", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "Ready to publish" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Publish future Program", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Version 3 is now used for workouts started from this point forward/i),
  ).toHaveCount(0);

  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft", exact: true }).last().click();
  await expect(page).toHaveURL(/\/program$/);

  expect(errors).toEqual([]);
});

test("day tabs and day warm-up copy controls remain keyboard and omission safe", async ({ page }) => {
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  const dayTabs = page.getByRole("tablist", { name: "Edit Program days" }).getByRole("tab");
  expect(await dayTabs.count()).toBeGreaterThan(1);
  const firstHref = await dayTabs.first().getAttribute("href");
  await dayTabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(dayTabs.nth(1)).toBeFocused();
  expect(page.url()).toContain(firstHref?.split("?")[0] ?? "/program/edit");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`day=${encodeURIComponent((await dayTabs.nth(1).getAttribute("href"))!.split("day=")[1])}`));

  await dayTabs.first().click();
  const warmup = page.getByRole("textbox", { name: "Warm-up instructions (optional)" });
  await warmup.fill("Five minutes easy, then two ramp-up sets.");
  await expectSaved(page);
  await page.getByRole("button", { name: "Copy to days", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Copy this warm-up" });
  await dialog.getByRole("checkbox").first().check();
  await dialog.getByRole("button", { name: "Copy warm-up", exact: true }).click();
  await expectSaved(page);

  await dayTabs.nth(1).click();
  await expect(warmup).toHaveValue("Five minutes easy, then two ramp-up sets.");
  await warmup.fill("A different existing warm-up.");
  await expectSaved(page);
  await dayTabs.first().click();
  await page.getByRole("button", { name: "Apply to all", exact: true }).click();
  await page.getByRole("button", { name: "Replace warm-ups", exact: true }).click();
  await expectSaved(page);
  await dayTabs.nth(1).click();
  await expect(warmup).toHaveValue("Five minutes easy, then two ramp-up sets.");
  await page.getByRole("button", { name: "Clear this day", exact: true }).click();
  await expect(warmup).toHaveValue("");
});

test("local interpreter reviews numbered multi-day notes without changing work targets", async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/program/import");
  await expectSaved(page);
  const before: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  const sections: string[] = ["Apply these changes to future scheduled workouts only. Preserve all completed workout history."];
  for (const [dayIndex, day] of before.days.entries()) {
    await page.getByRole("tablist", { name: "Edit Program days" }).getByRole("tab").nth(dayIndex).click();
    const label = page.locator(`#editor-${day.exercises[0].lineageId}-label`);
    await expect(label).toBeVisible();
    sections.push(`DAY ${dayIndex + 1}\n1. ${(await label.textContent())!.trim()}\n- Preserve the current sets, reps, load target, rest time and exercise order.\n- Replace notes with:\n  "Keep the trunk and arms steady. Use 3 RIR."\n2. All other Day ${dayIndex + 1} exercises\n- Preserve the current exercises, set counts, rep ranges, load targets, rest times, exercise order and supersets.`);
  }
  sections.push("ALL DAYS — NOTES ONLY\nThe following are authored guidance only. Do not change logging validation or progression logic.\n- Record actual effort honestly.");
  const request = sections.join("\n\n");
  await page.getByLabel("What should change?").fill(request);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  const region = page.getByRole("region", { name: "Proposed text changes" });
  await expect(region.getByRole("heading", { name: "Changes ready to review" })).toBeVisible();
  await expect(region.getByRole("checkbox")).toHaveCount(before.days.length);
  await expect(page.getByLabel("What should change?")).toHaveValue(request);
  expect((await (await page.request.get("/api/program/draft")).json()).draft.document).toEqual(before);
  await assertNoHorizontalOverflow(page);
  await region.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("numbered-program-proposal-mobile.png") });
  await region.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const saved = (await (await page.request.get("/api/program/draft")).json()).draft;
  const after: ProgramDocumentV3 = saved.document;
  for (const [index, day] of after.days.entries()) {
    expect(day.exercises[0].notes).toBe("Keep the trunk and arms steady. Use 3 RIR.");
    expect({ ...day.exercises[0], notes: before.days[index].exercises[0].notes }).toEqual(before.days[index].exercises[0]);
    expect(day.exercises.slice(1)).toEqual(before.days[index].exercises.slice(1));
    expect(day.supersets).toEqual(before.days[index].supersets);
    expect(day.warmupItems).toEqual(before.days[index].warmupItems);
  }
  const restored = await page.request.put("/api/program/draft", { headers: { origin: "http://127.0.0.1:3100" }, data: { draftId: saved.id, expectedRevision: saved.revision, mutationId: crypto.randomUUID(), document: before } });
  expect(await restored.json()).toMatchObject({ status: "saved" });
});

test("partial text update applies only selected explicit changes", async ({ page }) => {
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  await page.getByLabel("Update current Program").check();
  await page.getByLabel("What should change?").fill(
    "Change Barbell Back Squat to 4 sets of 5 reps with 2 min 30 sec rest. Leave every unmentioned day and exercise unchanged.",
  );
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  await expect(page.getByText("Changes ready to review", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Proposed text changes" }).getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const editor = page.locator("article[aria-labelledby]").first();
  await expect(editor.getByLabel("Work sets")).toHaveValue("4");
  await expect(editor.getByLabel("Minimum reps")).toHaveValue("5");
  await expect(editor.getByLabel("Minutes")).toHaveValue("2");
  await expect(editor.getByLabel("Seconds")).toHaveValue("30");
});

test("local interpreter applies independent changes then resolves the remaining candidate without replay", async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/program/import");
  await expectSaved(page);
  const before: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  const firstName = async (dayIndex = 0) => {
    const label = page.locator(`#editor-${before.days[dayIndex].exercises[0].lineageId}-label`);
    await expect(label).toBeVisible();
    return (await label.textContent())!.trim();
  };
  const source = await firstName();
  await page.getByRole("tablist", { name: "Edit Program days" }).getByRole("tab").nth(1).click();
  const independent = await firstName(1);
  await page.getByLabel("What should change?").fill(`Day 1\nReplace ${source} with Seated Push-Up.\nSuggested starting prescription: 3 × 6–9, rest 75 seconds.\nDay 2\n${independent}:\nReplace notes with: Use 2 RIR.`);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  const region = page.getByRole("region", { name: "Proposed text changes" });
  await expect(region.getByRole("heading", { name: "Resolved changes and questions" })).toBeVisible();
  await expect(region.getByRole("checkbox")).toHaveCount(1);
  await region.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const partial: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  expect(partial.days[0]).toEqual(before.days[0]);
  expect(partial.days[1].exercises[0].notes).toBe("Use 2 RIR");
  // Switching import modes must retain the applied-instruction ledger too.
  await page.getByRole("button", { name: "Import a complete routine instead", exact: true }).click();
  await page.getByRole("button", { name: "Update current Program from text", exact: true }).click();
  await expect(region).toBeVisible();
  await region.getByRole("radio", { name: /^Push-Up / }).check();
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  await expect(region.getByRole("heading", { name: "Changes ready to review" })).toBeVisible();
  await expect(region.getByRole("checkbox")).toHaveCount(1);
  await assertNoHorizontalOverflow(page);
  await region.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("contextual-edit-partial-review-mobile.png") });
  await region.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const after: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  expect(after.days[0].exercises[0]).toMatchObject({ sets: 3, repMin: 6, repMax: 9, restSec: 75, targetLoad: null });
  expect(after.days[1]).toEqual(partial.days[1]);
  const saved = (await (await page.request.get("/api/program/draft")).json()).draft;
  const restored = await page.request.put("/api/program/draft", { headers: { origin: "http://127.0.0.1:3100" }, data: { draftId: saved.id, expectedRevision: saved.revision, mutationId: crypto.randomUUID(), document: before } });
  expect(await restored.json()).toMatchObject({ status: "saved" });
});

test("local interpreter blocks unresolved instructions then applies an atomic replacement without AI", async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/program/edit");
  await expectSaved(page);
  const before: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  const card = page.locator("article[aria-labelledby]").first();
  const labelId = await card.getAttribute("aria-labelledby");
  const name = (await page.locator(`#${labelId}`).textContent())!.trim();
  const request = `Day A\nSet ${name} to 6–9 reps.\nIf convenient, replace ${name} with Push-Up.`;
  await page.getByLabel("What should change?").fill(request);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  const region = page.getByRole("region", { name: "Proposed text changes" });
  await expect(region.getByRole("heading", { name: "Clarification needed before any changes" })).toBeVisible();
  await expect(region.getByRole("button", { name: "Apply selected changes", exact: true })).toBeDisabled();
  await expect(region.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByLabel("What should change?")).toHaveValue(request);
  expect((await (await page.request.get("/api/program/draft")).json()).draft.document).toEqual(before);
  await assertNoHorizontalOverflow(page);
  await region.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("local-parser-clarification-mobile.png") });

  const clarified = `Day A\nReplace ${name} with Push-Up.\nSuggested starting prescription: 3 × 6–9; rest 75 seconds.\nUse a controlled lowering phase.`;
  await page.getByLabel("What should change?").fill(clarified);
  await expect(region).toHaveCount(0);
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  await expect(region.getByRole("heading", { name: "Changes ready to review" })).toBeVisible();
  await expect(region.getByRole("checkbox")).toHaveCount(1);
  await region.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const after: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  expect(after.days[0].exercises[0]).toMatchObject({ sets: 3, repMin: 6, repMax: 9, restSec: 75, notes: "Use a controlled lowering phase", targetLoad: null, targetLoadUnit: null });
  expect(after.days[0].exercises[0].lineageId).not.toBe(before.days[0].exercises[0].lineageId);
  expect(after.days[0].exercises.slice(1)).toEqual(before.days[0].exercises.slice(1));
  expect(after.days.slice(1)).toEqual(before.days.slice(1));
  await page.reload();
  await expectSaved(page);
  expect((await (await page.request.get("/api/program/draft")).json()).draft.document).toEqual(after);
  await page.screenshot({ path: testInfo.outputPath("local-parser-applied-mobile.png"), fullPage: true });
  // Restore this disposable draft so the existing ordered journeys keep their fixture.
  const saved = (await (await page.request.get("/api/program/draft")).json()).draft;
  const restored = await page.request.put("/api/program/draft", { headers: { origin: "http://127.0.0.1:3100" }, data: { draftId: saved.id, expectedRevision: saved.revision, mutationId: crypto.randomUUID(), document: before } });
  expect(await restored.json()).toMatchObject({ status: "saved" });
});

test("builds, reviews, and explicitly accepts one deterministic session proposal without changing the Program", async ({ page, context }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) errors.push(message.text());
  });
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Check Program", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Ready to publish" })).toBeVisible();
  await page.getByRole("button", { name: "Publish future Program", exact: true }).click();
  await expect(
    page.getByText(/workouts started from this point forward/i),
  ).toBeVisible();
  await page.goto("/program");
  const versionBefore = await page.locator("header").getByText(/^v\d+$/).textContent();
  await page.screenshot({ path: testInfo.outputPath("compiler-before.png"), fullPage: true });
  await page.getByText("Build session proposal", { exact: true }).click();
  await expect(page).toHaveTitle(/Build session proposal/);
  await expect(page.getByText("Nothing here changes the saved Program", { exact: false })).toBeVisible();
  await page.getByLabel("Time available").fill("90");
  await page.getByLabel("Energy context").selectOption("low");
  await page.getByRole("button", { name: "Review deterministic proposal", exact: true }).click();
  await expect(page).toHaveURL(/\/program\/compile\/[0-9a-f-]+$/);
  await expect(page).toHaveTitle(/Review session proposal/);
  await expect(page.getByRole("heading", { name: "Proposed session", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Every choice", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Intent result", exact: true })).toBeVisible();
  await expect(page.getByText(/no dose authority/i)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("compiler-after-review.png"), fullPage: true });

  const proposalPath = new URL(page.url()).pathname;
  const recoveryPage = await context.newPage();
  await recoveryPage.goto("/program");
  await expect(recoveryPage.getByRole("heading", { name: "Resume session proposal", exact: true })).toBeVisible();
  await recoveryPage.getByText("Review proposal", { exact: true }).click();
  await expect(recoveryPage).toHaveURL(new RegExp(`${proposalPath}$`));
  await recoveryPage.close();

  await page.setViewportSize({ width: 320, height: 760 });
  await page.evaluate(() => { document.documentElement.dataset.fontSize = "extra-large"; });
  await expect.poll(() => page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeCloseTo(23.2, 1);
  await assertNoHorizontalOverflow(page);
  const reviewCheckbox = page.getByRole("checkbox", { name: /I reviewed the exercises/ });
  await reviewCheckbox.focus();
  await expect(reviewCheckbox).toBeFocused();
  await reviewCheckbox.check();
  await page.getByRole("button", { name: "Accept and start workout", exact: true }).click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);

  const programCheck = await context.newPage();
  await programCheck.goto("/program");
  await expect(programCheck.locator("header").getByText(versionBefore ?? "v3", { exact: true })).toBeVisible();
  await programCheck.close();

  const discard = page.getByRole("button", { name: "Discard workout", exact: true });
  if (await discard.count()) {
    await discard.click();
    await page
      .getByRole("dialog", { name: /Discard .*\?$/ })
      .getByRole("button", { name: "Confirm discard", exact: true })
      .click();
  }
  expect(errors).toEqual([]);
});

test("edits minutes, copies day options, and drops an exercise around a non-contiguous group", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  const state = await (await page.request.get("/api/program/draft")).json();
  const document = state.draft.document;
  const day = document.days[0];
  expect(day.exercises.length).toBeGreaterThanOrEqual(5);
  day.intent.identity = { kind: "anchor_slots", anchorSlotLineageIds: [day.exercises[0].lineageId] };
  document.days[1].intent.identity = { kind: "movement_balance", anchorSlotLineageIds: [] };
  const [lead, a, moving, b, c] = day.exercises;
  const groupKey = crypto.randomUUID();
  day.supersets = [{ key: groupKey, name: "Synthetic three-member group", structureStatus: "canonical", plannedRounds: 3, restBetweenMembersSec: 0, restBetweenRoundsSec: 75, restAfterRoundSec: 75 }];
  day.exercises.forEach((slot: { supersetKey: string | null; groupMemberOrderIdx: number | null }) => { slot.supersetKey = null; slot.groupMemberOrderIdx = null; });
  [a, b, c].forEach((slot, index) => {
    slot.supersetKey = groupKey; slot.groupMemberOrderIdx = index; slot.sets = 3; slot.setNotes = [null, null, null];
    slot.intent.minimumDose = { unit: "sets", value: 1 };
    slot.intent.idealDose = { unit: "sets", value: 3 };
  });
  day.warmupItems = [{ key: crypto.randomUUID(), beforeSlotLineageId: moving.lineageId, label: "Synthetic anchored practice", reps: 6, load: null, loadUnit: null, loadPercent: null, loadText: null, notes: null }];
  const seeded = await page.request.put("/api/program/draft", { headers: { origin: "http://127.0.0.1:3100" }, data: { draftId: state.draft.id, expectedRevision: state.draft.revision, mutationId: crypto.randomUUID(), document } });
  expect(await seeded.json()).toMatchObject({ status: "saved" });
  await page.reload();
  await expectSaved(page);
  const advanced = page.locator("details").filter({ has: page.locator("summary", { hasText: "Advanced session options" }) }).first();
  await advanced.locator("summary").click();
  const minimum = page.getByLabel("Usual time — minimum", { exact: true });
  await minimum.fill("5");
  await expectSaved(page);
  await minimum.press("Backspace");
  await expect(minimum).toHaveValue("");
  await expect(page.getByRole("status")).not.toContainText("All changes saved");
  await page.reload();
  await advanced.locator("summary").click();
  await expect(minimum).toHaveValue("");
  await minimum.fill("42");
  await page.getByLabel("Usual time — maximum", { exact: true }).fill("80");
  await page.getByLabel("Shortest useful session", { exact: true }).fill("20");
  await expectSaved(page);
  await page.getByRole("button", { name: "Use for all days", exact: true }).click();
  await expectSaved(page);
  const copied = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  for (const [index, result] of copied.days.entries()) {
    expect(result.intent.targetDuration).toEqual({ minMinutes: 42, maxMinutes: 80 });
    expect(result.intent.identity).toEqual(document.days[index].intent.identity);
  }
  await advanced.locator("summary").click();
  await page.setViewportSize({ width: 390, height: 844 });
  const source = page.locator(`[data-program-slot-lineage="${moving.lineageId}"]`);
  const destination = page.locator(`[data-program-slot-lineage="${a.lineageId}"]`);
  await source.scrollIntoViewIfNeeded();
  const handle = source.getByRole("button", { name: /^Drag .* to reorder$/ });
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await destination.scrollIntoViewIfNeeded();
  const target = await destination.boundingBox();
  expect(target).not.toBeNull();
  await page.mouse.move(target!.x + target!.width / 2, target!.y + 10, { steps: 8 });
  await expect(page.getByText("Drop here", { exact: true })).toBeVisible();
  await page.mouse.up();
  await expectSaved(page);
  const moved = (await (await page.request.get("/api/program/draft")).json()).draft.document.days[0];
  expect(moved.exercises.slice(0, 5).map((slot: { lineageId: string }) => slot.lineageId)).toEqual([lead.lineageId, moving.lineageId, a.lineageId, b.lineageId, c.lineageId]);
  expect(moved.supersets).toEqual(day.supersets);
  expect(moved.warmupItems).toEqual(day.warmupItems);
  await page.reload();
  await expectSaved(page);
  await source.getByRole("button", { name: /^Drag .* to reorder$/ }).press("ArrowDown");
  await expectSaved(page);
  const keyboard = (await (await page.request.get("/api/program/draft")).json()).draft.document.days[0];
  expect(keyboard.exercises[2].lineageId).toBe(moving.lineageId);
  expect(keyboard.warmupItems).toEqual(day.warmupItems);
  await assertNoHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("reorder-mobile.png"), fullPage: true });
});


test("publishes loaded seconds per side and records the performed measurement on mobile", async ({ page }, testInfo) => {
  await signIn(page);
  // Prior compiler coverage deliberately leaves an active synthetic workout.
  const discardExisting = page.getByRole("button", { name: "Discard this workout", exact: true });
  if (await discardExisting.count()) {
    await discardExisting.click();
    await page.getByRole("dialog", { name: /Discard .+\?/ }).getByRole("button", { name: "Confirm discard", exact: true }).click();
    await expect(discardExisting).toHaveCount(0);
  }
  await page.goto("/program/edit");
  await expectSaved(page);
  const state = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  const editor = page.locator("article[aria-labelledby]").first();
  await editor.getByRole("button", { name: "Replace exercise", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Replace this exercise", exact: true });
  await picker.getByLabel("Search exercise library").fill("Kettlebell Suitcase Carry");
  await picker.getByRole("button", { name: "View details for Kettlebell Suitcase Carry", exact: true }).click();
  await picker.getByRole("button", { name: "Replace exercise", exact: true }).click();
  await page.getByRole("button", { name: /^Kettlebell Suitcase Carry Exercise 1 / }).click();
  await expect(editor.getByRole("alert")).toContainText("needs a time target instead of reps");
  await editor.getByLabel("How to measure this exercise").selectOption("time_per_side");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await editor.getByLabel("Minimum seconds per side").fill("30");
  await editor.getByLabel("Maximum seconds per side").fill("45");
  await editor.getByLabel("Target load").fill("20");
  await expect(editor.getByLabel("Minimum reps", { exact: true })).toHaveCount(0);
  await expectSaved(page);
  await page.reload();
  await expect(editor.getByLabel("Minimum seconds per side")).toHaveValue("30");
  await page.screenshot({ path: testInfo.outputPath("timed-prescription-desktop.png"), fullPage: true });
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Check Program", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Ready to publish" })).toBeVisible();
  await expect(page.getByText(/30–45 sec\/side/).first()).toBeVisible();
  await page.getByRole("button", { name: "Publish future Program", exact: true }).click();
  await expect(page.getByText("Future Program published", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/today");
  const alternateDays = page.getByTestId("alternate-program-days");
  await alternateDays.locator("summary").click();
  await alternateDays.getByRole("button", { name: state.days[0].name, exact: false }).click();
  const start = page.getByRole("button", { name: "Start workout", exact: true });
  await waitForHydratedServerAction(start);
  await start.click();
  await expect(page).toHaveURL(/\/session\/[0-9a-f-]+$/);
  const timedInput = page.getByLabel("Seconds per side — both sides completed", { exact: true });
  await expect(timedInput).toBeVisible();
  await timedInput.fill("35");
  await page.screenshot({ path: testInfo.outputPath("timed-entry-mobile.png"), fullPage: true });
  const log = page.getByRole("button", { name: /^Log set(?: 1)?$/ }).filter({ visible: true }).first();
  await page.context().setOffline(true);
  await log.click();
  await expect(page.getByText(/35 sec\/side/).first()).toBeVisible();
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => page.evaluate(() => {
    const raw = localStorage.getItem("workout-tracker:workout-set-outbox:v1");
    return raw ? (JSON.parse(raw).entries?.length ?? 0) : 0;
  })).toBe(0);
  await page.reload();
  // Acknowledged sets live in the focused view's native history disclosure.
  // Pending evidence above must stay visible without opening it.
  const savedHistory = page.getByTestId("current-exercise-card").getByTestId("focused-set-history");
  await openNativeDetails(savedHistory);
  const savedMeasurement = savedHistory.locator('[data-set-row-state="saved"]');
  await expect(savedMeasurement.getByText(/20 lb · 35 sec\/side/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("timed-history-mobile.png"), fullPage: true });
  await assertNoHorizontalOverflow(page);
  await page.goto("/today");
  await page.getByRole("button", { name: "Discard this workout", exact: true }).click();
  await page.getByRole("dialog", { name: /Discard .+\?/ }).getByRole("button", { name: "Confirm discard", exact: true }).click();

});

test("free-form warmup edits carry pasted text into a reviewed draft and preserve work", async ({ page }, testInfo) => {
  await signIn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/program/edit");
  await expectSaved(page);
  const firstEditor = page.locator("article[aria-labelledby]").first();
  const labelId = await firstEditor.getAttribute("aria-labelledby");
  const exerciseName = await page.locator(`#${labelId}`).textContent();
  expect(exerciseName).toBeTruthy();
  await page.goto("/program/import");
  const request = `Update warm-up only. Keep all working prescriptions unchanged.\nDay A\nBefore ${exerciseName!.trim()}:\n• Easy rehearsal × 7.\n• 20 kg × 4.\n• Then working sets.`;
  await expectSaved(page);
  await page.getByLabel("What should change?").fill(request);
  // Switching to a full import and back retains the request, but an ordinary
  // existing-Program paste starts in the no-provider editor.
  await page.getByRole("button", { name: "Import a complete routine instead", exact: true }).click();
  await expect(page.getByLabel("Paste your Program")).toHaveValue(request);
  await page.getByRole("button", { name: "Update current Program from text", exact: true }).click();
  await expectSaved(page);
  await expect(page.getByLabel("What should change?")).toHaveValue(request);
  const before: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  await page.getByRole("button", { name: "Compare and propose changes", exact: true }).click();
  const proposalRegion = page.getByRole("region", { name: "Proposed text changes" });
  await expect(proposalRegion).toBeVisible();
  await expect(proposalRegion.getByText("Easy rehearsal × 7", { exact: false })).toBeVisible();
  await expect(proposalRegion.getByText("Preparation set × 4 at 20 kg", { exact: false })).toBeVisible();
  await proposalRegion.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("text-edit-proposal-mobile.png") });
  const unmodified: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  expect(unmodified).toEqual(before);
  await page.getByRole("button", { name: "Apply selected changes", exact: true }).click();
  await expectSaved(page);
  const after: ProgramDocumentV3 = (await (await page.request.get("/api/program/draft")).json()).draft.document;
  expect(after.days[0].warmupItems).toContainEqual(expect.objectContaining({ label: "Easy rehearsal", beforeSlotLineageId: before.days[0].exercises[0].lineageId, reps: 7 }));
  expect(after.days[0].warmupItems).toContainEqual(expect.objectContaining({ load: 20, loadUnit: "kg", beforeSlotLineageId: before.days[0].exercises[0].lineageId, reps: 4 }));
  for (const [dayIndex, day] of before.days.entries()) {
    expect(after.days[dayIndex].supersets).toEqual(day.supersets);
    for (const [slotIndex, slot] of day.exercises.entries()) {
      expect({ ...after.days[dayIndex].exercises[slotIndex], warmupNotes: slot.warmupNotes, warmupSets: slot.warmupSets }).toEqual(slot);
    }
  }
  await page.reload();
  await page.goto("/program/edit");
  await expectSaved(page);
  expect((await (await page.request.get("/api/program/draft")).json()).draft.document).toEqual(after);
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.screenshot({ path: testInfo.outputPath("text-edit-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("ignores a late review and retains the draft after an incomplete publication reply", async ({ page }) => {
  await signIn(page);
  await page.goto("/program/edit");
  await expectSaved(page);
  const name = page.getByLabel("Program name");
  const reviewButton = page.getByRole("button", { name: "Review changes", exact: true });
  await name.fill("First saved version");
  await expectSaved(page);

  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let reviewReady = false;
  await page.route("**/api/program/draft/review", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    reviewReady = true;
    await pending;
    await route.fulfill({ response });
  }, { times: 1 });
  await reviewButton.click();
  try {
    await expect.poll(() => reviewReady).toBe(true);
    await name.fill("Later edit to keep");
  } finally {
    release();
  }
  await expect(reviewButton).toBeEnabled();
  await expect(page.getByRole("tab", { name: "Edit", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(name).toHaveValue("Later edit to keep");
  await reviewButton.click();
  const publish = page.getByRole("button", { name: "Publish future Program", exact: true });
  await expect(publish).toBeEnabled();
  // A successful transport without a receipt cannot confirm publication.
  await page.route("**/api/program/draft/publish", (route) => route.fulfill({
    status: 200, json: { status: "published", version: {} },
  }), { times: 1 });
  await publish.click();
  await expect(page.getByText(/Publication could not be confirmed/)).toBeVisible();
  await expect(page.getByText("Future Program published", { exact: true })).toHaveCount(0);
  await expect(publish).toBeEnabled();
  await page.reload();
  await expect(name).toHaveValue("Later edit to keep");
  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft", exact: true }).last().click();
  await expect(page).toHaveURL(/\/program$/);
});
