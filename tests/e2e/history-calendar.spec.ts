import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  isCorrelatedWebKitRscPrefetchCancellation,
  isExpectedWebKitRscHistoryLinkCancellation,
  isExpectedWebKitRscLinkCancellation,
  observeNextRscPrefetches,
} from "../helpers/webkit-rsc-prefetch-errors";

const HISTORY_CALENDAR_EMAIL = "history-calendar.e2e@example.com";
const APP_SHELL_LINK_PATHS = new Set([
  "/today",
  "/history",
  "/coach",
  "/program",
  "/settings",
]);

async function waitForReactHandler(locator: Locator) {
  await expect
    .poll(async () =>
      locator.evaluate((element) =>
        Object.getOwnPropertyNames(element).some((name) =>
          name.startsWith("__reactProps$")
        )
      )
    )
    .toBe(true);
}

async function signIn(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill(email);
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForReactHandler(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
}

async function recordActivity(
  page: Page,
  title: string,
  localStart: string,
  duration = "30",
) {
  const [minutes, seconds = ""] = duration.split(":");
  await page.goto("/activity/new");
  await page.getByLabel("Title (optional)").fill(title);
  const [date, time] = localStart.split("T");
  await page.getByLabel("Date", { exact: true }).fill(date);
  await page.getByLabel("Start time", { exact: true }).fill(time);
  const minutesInput = page.getByLabel("Minutes", { exact: true });
  const secondsInput = page.getByLabel("Seconds", { exact: true });
  await expect(minutesInput).toHaveAttribute("inputmode", "numeric");
  await expect(secondsInput).toHaveAttribute("inputmode", "numeric");
  await minutesInput.fill(minutes);
  if (seconds) {
    await secondsInput.fill(seconds);
  }
  const save = page.getByRole("button", {
    name: "Record activity",
    exact: true,
  });
  await waitForReactHandler(save);
  await save.click();
  await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
}

function ownerLocalDate(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return ownerLocalDateFromKey(
    `${value.year}-${value.month}-${value.day}`,
    offsetDays
  );
}

function ownerLocalDateFromKey(key: string, offsetDays = 0) {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return {
    key: date.toISOString().slice(0, 10),
    label: new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(date),
  };
}

test("calendar-first History opens a recoverable retrospective entry flow", async ({
  page,
  browserName,
}) => {
  const errors: string[] = [];
  const primaryDate = browserName === "webkit" ? "2020-01-06" : "2020-01-01";
  const primaryLabel =
    browserName === "webkit"
      ? "Monday, January 6, 2020"
      : "Wednesday, January 1, 2020";
  const nextDate = browserName === "webkit" ? "2020-01-07" : "2020-01-02";
  const prefetches = observeNextRscPrefetches(page, browserName);
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await signIn(page, HISTORY_CALENDAR_EMAIL);
  await page.goto("/settings");
  const extraLarge = page.getByRole("radio", { name: /Extra large/ });
  await extraLarge.click();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.fontSize))
    .toBe("extra-large");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `/history?range=all&calendarView=year&calendarDate=${primaryDate}`
  );
  await page.waitForLoadState("networkidle");
  await prefetches.settle();
  errors.length = 0;

  await expect(page.getByRole("heading", {
    name: "Calendar",
    exact: true,
  })).toHaveCount(0);
  const calendarTitle = page.getByRole("heading", {
    name: "Training calendar",
    exact: true,
  });
  await expect(calendarTitle).toBeVisible();
  const actionSignal = page.getByText("One thing to review", { exact: true });
  expect(await actionSignal.count()).toBeLessThanOrEqual(1);
  if ((await actionSignal.count()) === 1) {
    const [signalBox, calendarBox] = await Promise.all([
      actionSignal.boundingBox(),
      calendarTitle.boundingBox(),
    ]);
    expect(signalBox).not.toBeNull();
    expect(calendarBox).not.toBeNull();
    expect(signalBox!.y).toBeLessThan(calendarBox!.y);
  }

  const selectedPastDate = page.getByRole("button", {
    name: `${primaryLabel}: Add a workout or activity`,
    exact: true,
  });
  await expect(selectedPastDate).toBeVisible();
  await expect(page.locator("[data-calendar-action][tabindex='0']")).toHaveCount(
    1
  );
  await selectedPastDate.focus();
  await selectedPastDate.press("ArrowRight");
  await expect(
    page.locator(
      `[data-calendar-action][data-calendar-date="${nextDate}"]`,
    )
  ).toBeFocused();

  await selectedPastDate.click();
  const emptyDayChooser = page.getByRole("dialog", { name: "Add to this day" });
  const activityEntry = emptyDayChooser.getByRole("button", {
    name: "Record activity",
    exact: true,
  });
  await expect(activityEntry).toHaveAttribute(
    "href",
    new RegExp(`/activity/new\\?.*date=${primaryDate}`),
  );
  await activityEntry.click();
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(primaryDate);
  await expect(page.getByLabel("Start time", { exact: true })).toHaveValue("");
  await page.goBack();
  await page.getByRole("button", {
    name: `${primaryLabel}: Add a workout or activity`,
    exact: true,
  }).click();
  await page.getByRole("dialog", { name: "Add to this day" })
    .getByRole("button", { name: "Record workout", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/history/record\\?.*date=${primaryDate}`),
  );
  await expect(
    page.getByRole("heading", {
      name: `Record workout on ${primaryLabel}`,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Record standalone activity",
      exact: true,
    }),
  ).toHaveAttribute("href", new RegExp(`/activity/new\\?.*date=${primaryDate}`));
  await expect(
    page.getByText(
      /Set times are separate from the total workout time/i,
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      /choose Exact local start and enter its duration below/i,
    ),
  ).toBeVisible();
  await expect(page.getByText("Enter only facts you remember.")).toBeVisible();
  await page.getByRole("radio", { name: /Performed from Program/ }).click();
  await page.getByLabel("Program day", { exact: true }).selectOption({ index: 1 });
  await page
    .getByRole("button", { name: "Choose a performed substitution" })
    .click();
  const substitutionPicker = page.getByRole("dialog", {
    name: "Choose the performed exercise",
  });
  await substitutionPicker
    .getByLabel("Search exercise library")
    .fill("Overhead Cable Triceps Extension");
  await substitutionPicker
    .getByRole("button", {
      name: "View details for Overhead Cable Triceps Extension",
      exact: true,
    })
    .click();
  await substitutionPicker
    .getByRole("button", { name: "Use as performed exercise" })
    .click();
  await page.getByLabel("Substitution reason").selectOption("other");
  await page
    .getByLabel(/set 1 outcome/i)
    .selectOption("completed");
  await page.getByLabel("Weight (lb)").first().fill("45");
  await page.getByLabel("Repetitions").first().fill("8");
  await page.getByLabel(/Effort \(RPE/).first().fill("8");
  await page.getByRole("button", { name: "Add extra set" }).click();
  await page.getByLabel("Weight (lb)").last().fill("20");
  await page.getByLabel("Repetitions").last().fill("12");
  await expect(page.getByText("Program target:")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Recovered this browser’s draft")).toBeVisible();
  await expect(page.getByLabel("Weight (lb)").first()).toHaveValue("45");
  await expect(page.getByLabel("Repetitions").first()).toHaveValue("8");
  await expect(
    page.getByRole("button", {
      name: "Performed: Overhead Cable Triceps Extension",
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Extra set 1 · Added to this workout"),
  ).toBeVisible();
  await expect(page.getByLabel("Weight (lb)").last()).toHaveValue("20");
  await expect(page.getByLabel("Repetitions").last()).toHaveValue("12");
  await page.getByRole("button", { name: "Review workout" }).click();
  await expect(page.getByText("2 completed")).toBeVisible();
  await expect(page.getByText("2 unknown")).toBeVisible();
  await expect(page.getByText("Date only — time and duration unknown")).toBeVisible();
  await expect(page.getByText(/Starter Program/)).toBeVisible();
  await expect(
    page.getByText(
      "Performed Overhead Cable Triceps Extension instead of Barbell Back Squat · Other",
    ),
  ).toBeVisible();
  await expect(page.getByText("Extra set 1: Completed")).toBeVisible();
  await page.getByRole("button", { name: "Save completed workout" }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?/);
  await expect(page.getByText(/Entered after the workout/).first()).toBeVisible();
  await expect(page.getByText("Linked to Program day")).toBeVisible();
  await expect(page.getByText(/Time and duration unknown/)).toBeVisible();
  await expect(
    page.getByText(
      /Performed Overhead Cable Triceps Extension instead of Barbell Back Squat/,
    ),
  ).toBeVisible();
  await expect(page.getByText("Extra set 1", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "20 lb × 12 reps (repetition counting basis unknown)",
      { exact: true },
    ),
  ).toBeVisible();

  await page.getByRole("button", { name: "Back to history" }).click();
  await expect(page).toHaveURL(/\/history\?/);
  await expect(
    page.getByRole("link", {
      name: new RegExp(`${primaryLabel}: Open`),
    }),
  ).toBeVisible();

  await page.goto(
    `/history/record?range=all&calendarView=year&calendarDate=${primaryDate}&date=${primaryDate}`,
  );
  await page.getByRole("radio", { name: /Performed from Program/ }).click();
  await page.getByLabel("Program day", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel(/set 1 outcome/i).selectOption("completed");
  await page.getByLabel("Weight (lb)").first().fill("45");
  await page.getByLabel("Repetitions").first().fill("8");
  await page.getByRole("button", { name: "Review workout" }).click();
  await page.getByRole("button", { name: "Save completed workout" }).click();
  await expect(
    page.getByText("Another workout is already recorded on this date"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save completed workout" }),
  ).toBeDisabled();
  await page
    .getByText("This is a separate workout on the same date")
    .click();
  await expect(
    page.getByRole("button", { name: "Save completed workout" }),
  ).toBeEnabled();

  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflow).toBe(false);
  await page.goBack();

  const targetDate = browserName === "webkit" ? "2020-01-03" : "2020-01-02";
  const targetLabel =
    browserName === "webkit"
      ? "Friday, January 3, 2020"
      : "Thursday, January 2, 2020";
  await recordActivity(
    page,
    "Power Walk",
    `${targetDate}T10:00`,
    "42:30",
  );
  await expect(page.getByText("42 min 30 sec", { exact: true })).toBeVisible();
  await expect(page.getByText(/Time and duration unknown/)).toHaveCount(0);
  await page.goto("/activity/new");
  const powerWalkPreset = page.getByRole("button", {
    name: "Power Walk",
    exact: true,
  });
  await expect(powerWalkPreset).toBeVisible();
  await powerWalkPreset.click();
  await expect(page.getByLabel("Activity type")).toHaveValue("walk");
  await expect(page.getByLabel("Title (optional)")).toHaveValue("Power Walk");
  await expect(page.getByLabel("Minutes", { exact: true })).toHaveValue("");
  await page.getByLabel("Title (optional)").fill(`H1 ${browserName} second activity`);
  await page.getByLabel("Date", { exact: true }).fill(targetDate);
  await page.getByLabel("Start time", { exact: true }).fill("16:00");
  await page.getByLabel("Minutes", { exact: true }).fill("30");
  await page.getByRole("button", { name: "Record activity", exact: true }).click();
  await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
  await page.goto(
    `/history?range=all&calendarView=year&calendarDate=${targetDate}`
  );
  const chooser = page.getByRole("dialog", { name: "Choose a record" });
  await expect(chooser).toContainText(targetLabel);
  await expect(chooser).toContainText("Power Walk");
  await expect(chooser).toContainText(`H1 ${browserName} second activity`);
  await chooser
    .getByRole("button", { name: "Record another workout", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/history/record\\?.*date=${targetDate}`));
  await page.goBack();

  await page.setViewportSize({ width: 320, height: 700 });
  await expect(chooser).toBeVisible();
  const chooserBox = await chooser.boundingBox();
  expect(chooserBox).not.toBeNull();
  expect(chooserBox!.x).toBeGreaterThanOrEqual(0);
  expect(chooserBox!.x + chooserBox!.width).toBeLessThanOrEqual(320);
  await expect(
    chooser.getByRole("button", {
      name: "Record another workout",
      exact: true,
    })
  ).toBeVisible();
  await chooser.getByRole("button", { name: "Close" }).click();
  // 2020 is a past leap year. Every date should be actionable.
  await expect(page.locator("#history-calendar [data-calendar-action]")).toHaveCount(366);
  const undersizedDateActions = await page
    .locator("#history-calendar [data-calendar-action]")
    .evaluateAll((actions) =>
      actions
        .map((action) => {
          const box = action.getBoundingClientRect();
          return { date: action.getAttribute("data-calendar-date"), ...box.toJSON() };
        })
        .filter(({ width, height }) => width < 24 || height < 24)
    );
  expect(undersizedDateActions).toEqual([]);
  // A minimum height and square aspect ratio could push a Year button
  // into the next date, even when the page itself did not overflow.
  const overlappingDates = await page
    .locator("#history-calendar [data-calendar-action]")
    .evaluateAll((actions) =>
      actions.filter((action) => {
        const grid = action.parentElement!;
        const rect = action.getBoundingClientRect();
        const next = action.nextElementSibling;
        const index = [...grid.children].indexOf(action);
        return (
          rect.right > grid.getBoundingClientRect().right + 1 ||
          (index % 7 < 6 && next && rect.right > next.getBoundingClientRect().left + 1)
        );
      }).map((action) => action.getAttribute("data-calendar-date")),
    );
  expect(overlappingDates).toEqual([]);
  const calendarOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(calendarOverflow).toBe(false);
  await prefetches.settle();
  expect(
    errors.filter(
      (error) =>
        !(
          browserName === "webkit" &&
          /^\/127\.0\.0\.1:\d+\/history\/[0-9a-f-]+\?[^ ]*_rsc=[A-Za-z0-9_-]+ due to access control checks\.$/.test(
            error,
          )
        ) &&
        !isExpectedWebKitRscLinkCancellation(
          error,
          browserName,
          APP_SHELL_LINK_PATHS,
        ) &&
        !isExpectedWebKitRscHistoryLinkCancellation(error, browserName) &&
        !isCorrelatedWebKitRscPrefetchCancellation(
          error,
          browserName,
          prefetches.observedUrls,
        )
    )
  ).toEqual([]);
});

test("saves completed workout timing directly and discards cancelled edits", async ({
  page,
  browserName,
}) => {
  const sourceDate = browserName === "webkit" ? "2020-01-06" : "2020-01-01";
  const sourceLabel =
    browserName === "webkit"
      ? "Monday, January 6, 2020"
      : "Wednesday, January 1, 2020";
  const correctedDate =
    browserName === "webkit" ? "2020-01-05" : "2019-12-31";
  const correctedSummary =
    browserName === "webkit" ? "Sun, Jan 5" : "Tue, Dec 31";

  await signIn(page, HISTORY_CALENDAR_EMAIL);
  await page.goto(
    `/history?range=all&calendarView=year&calendarDate=${sourceDate}`,
  );
  const sourceWorkout = page.getByRole("link", {
    name: new RegExp(`${sourceLabel}: Open`),
  });
  await waitForReactHandler(sourceWorkout);
  await sourceWorkout.click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?/);
  await page.locator("#technical-record > summary").click();
  await page
    .getByRole("button", { name: "Correct workout timing", exact: true })
    .click();
  await page.getByLabel("Workout date").fill(correctedDate);
  await page.getByText("Exact local start", { exact: true }).click();
  await page.getByLabel("Local start time").fill("09:30:00");
  await page.getByLabel("Duration (minutes, optional)").fill("60");
  await page
    .getByRole("button", {
      name: "Save",
      exact: true,
    })
    .click();

  await expect(
    page.getByText(new RegExp(`${correctedSummary} · 9:30`)),
  ).toBeVisible();
  await expect(
    page
      .getByTestId("workout-summary")
      .getByText(/Record context:.*Edited records/),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByText(new RegExp(`${correctedSummary} · 9:30`)),
  ).toBeVisible();

  await page.locator("#technical-record > summary").click();
  await expect(page.getByText(/Timing corrected 1 time/)).toBeVisible();
  await page
    .getByRole("button", { name: "Correct workout timing", exact: true })
    .click();
  await page
    .getByRole("radio", {
      name: "Date only — wall-clock start and elapsed span unknown",
    })
    .click();
  await expect(
    page.getByRole("radio", { name: "Date only — wall-clock start and elapsed span unknown" }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await page
    .getByRole("button", { name: "Correct workout timing", exact: true })
    .click();
  await expect(
    page.getByRole("radio", { name: "Exact local start" }),
  ).toBeChecked();
  await page.getByLabel("Workout date").fill("2026-03-08");
  await page.getByLabel("Local start time").fill("02:30:00");
  await expect(
    page.getByText(/does not exist in America\/Toronto/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("owner-local today uses Today and future empty dates stay inert", async ({
  page,
}) => {
  const navigationDate = ownerLocalDate();
  await signIn(page, HISTORY_CALENDAR_EMAIL);
  await page.goto(
    `/history?range=all&calendarView=month&calendarDate=${navigationDate.key}`
  );

  const today = page.locator(
    '[data-calendar-action][aria-label$=": Open Today to record a workout"]'
  );
  await expect(today).toHaveCount(1);
  await expect(today).toHaveAttribute("href", "/today");
  const renderedToday = await today.getAttribute("data-calendar-date");
  expect(renderedToday).not.toBeNull();
  const tomorrow = ownerLocalDateFromKey(renderedToday!, 1);
  const future = page.locator(`time[datetime="${tomorrow.key}"]`);
  await expect(future).toHaveCount(1);
  await expect(future).toHaveAttribute(
    "aria-label",
    `${tomorrow.label}: No history`
  );
  await expect(future).not.toHaveAttribute("href");
  await expect(future).not.toHaveAttribute("tabindex", "0");
});

test("an unconfirmed save keeps the exact draft and safely retries", async ({
  page,
  context,
  browserName,
}) => {
  const date = browserName === "webkit" ? "2018-02-02" : "2018-02-01";
  await signIn(page, HISTORY_CALENDAR_EMAIL);
  await page.goto(
    `/history/record?range=all&calendarView=month&calendarDate=${date}&date=${date}`,
  );
  await page.getByRole("button", { name: "Add performed exercise" }).click();
  const picker = page.getByRole("dialog", {
    name: "Choose the performed exercise",
  });
  await picker.getByLabel("Search exercise library").fill("Barbell Back Squat");
  await picker
    .getByRole("button", { name: "View details for Barbell Back Squat" })
    .click();
  await picker.getByRole("button", { name: "Add to workout" }).click();
  await page.getByLabel("Weight (lb)").first().fill("47.5");
  await page.getByLabel("Repetitions").first().fill("9");
  await page.getByRole("button", { name: "Review workout" }).click();

  await context.setOffline(true);
  await page.getByRole("button", { name: "Save completed workout" }).click();
  await expect(
    page.getByText("The save response could not be confirmed"),
  ).toBeVisible();
  await expect(page.getByText(/won't create a duplicate/)).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("button", { name: "Save completed workout" }).click();
  await expect(page).toHaveURL(/\/history\/[0-9a-f-]+\?/);
  await expect(page.getByText(/Entered after the workout/).first()).toBeVisible();
  await expect(
    page.getByText(
      "47.5 lb × 9 reps (repetition counting basis unknown)",
      { exact: true },
    ),
  ).toBeVisible();
});

test("exact local times refuse DST gaps and require an overlap choice", async ({
  page,
}) => {
  await signIn(page, HISTORY_CALENDAR_EMAIL);
  await page.goto(
    "/history/record?range=all&calendarView=month&calendarDate=2025-03-09&date=2025-03-09",
  );
  await page.getByRole("radio", { name: /Exact local start/ }).click();
  await page.getByLabel("Local start time").fill("02:30");
  await page.getByRole("radio", { name: /Performed from Program/ }).click();
  await page.getByLabel("Program day", { exact: true }).selectOption({ index: 1 });
  await page.getByLabel(/set 1 outcome/i).selectOption("skipped");
  await page.getByLabel("Skip reason").selectOption("user_choice");
  await page.getByRole("button", { name: "Review workout" }).click();
  await expect(page.getByText(/does not exist in America\/Toronto/)).toBeVisible();

  await page.goto(
    "/history/record?range=all&calendarView=month&calendarDate=2025-11-02&date=2025-11-02",
  );
  await page.getByRole("radio", { name: /Exact local start/ }).click();
  await page.getByLabel("Local start time").fill("01:30");
  await expect(
    page.getByRole("group", { name: "Workout start time occurs twice" }),
  ).toBeVisible();
  await page.getByRole("radio", { name: /Earlier time/i }).click();
  await expect(
    page.getByRole("radio", { name: /Earlier time/i }),
  ).toBeChecked();
});

test.describe("manual activity time", () => {
  test.use({ timezoneId: "America/Toronto" });

  test("requires a repeated hour choice and preserves it after an unrelated edit", async ({ page }) => {
    await signIn(page, HISTORY_CALENDAR_EMAIL);
    await page.goto("/activity/new");
    const date = page.getByLabel("Date", { exact: true });
    const time = page.getByLabel("Start time", { exact: true });
    await date.fill("2025-03-09");
    await time.fill("02:30");
    await page.getByLabel("Minutes", { exact: true }).fill("21");
    const save = page.getByRole("button", { name: "Record activity", exact: true });
    await save.click();
    await expect(page.getByText(/does not exist in America\/Toronto/)).toBeVisible();
    await date.fill("2025-11-02");
    await time.fill("01:30");
    await save.click();
    await expect(page.getByText("Choose the earlier or later start time.")).toBeVisible();
    const later = page.getByRole("radio", { name: "Later time" });
    await later.check();
    await time.fill("01:31");
    await expect(later).not.toBeChecked();
    await later.check();
    await save.click();
    await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
    const id = new URL(page.url()).pathname.split("/").at(-1);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Title (optional)").fill("Autumn walk");
    await expect(later).toHaveCount(0);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: "Autumn walk" })).toBeVisible();
    await page.goto("/export");
    const download = page.waitForEvent("download");
    const trigger = page.getByRole("button", { name: "Download full backup", exact: true });
    await waitForReactHandler(trigger);
    await trigger.click();
    await page.getByRole("dialog", { name: "Download this backup?" })
      .getByRole("button", { name: "Download unencrypted JSON", exact: true }).click();
    const backup = JSON.parse(await readFile(await (await download).path(), "utf8"));
    const activity = backup.canonical.tables.health_activities.find((row: { id: string }) => row.id === id);
    expect(activity.timezone).toBe("America/Toronto");
    expect(new Date(activity.started_at).toISOString()).toBe("2025-11-02T06:31:00.000Z");
  });
});

test.describe("manual activity saves", () => {
  test.use({ timezoneId: "America/Toronto" });

  test("retries lost create and edit replies with one record, one version and original units", async ({ page }) => {
    // Backup downloads have a per-owner cooldown. Keep this fixture independent.
    await signIn(page, "activity-retries.e2e@example.com");
    await page.goto("/activity/new");
    await page.getByLabel("Title (optional)").fill("River path");
    await page.getByLabel("Date", { exact: true }).fill("2025-07-14");
    await page.getByLabel("Start time", { exact: true }).fill("07:08");
    await page.getByLabel("Minutes", { exact: true }).fill("15");
    await page.getByLabel("Seconds", { exact: true }).fill("22");
    await page.getByLabel("Distance (optional)").fill("1.25");
    await page.getByLabel("Distance unit").selectOption("mi");
    await page.getByLabel("Elevation gain (optional)").fill("72");
    await page.getByLabel("Elevation unit").selectOption("ft");

    async function loseReplyAndRetry(button: string) {
      let delivered = false;
      await page.route("**/activity/**", async route => {
        const req = route.request();
        if (!delivered && req.method() === "POST" && req.headers()["next-action"] &&
            req.postData()?.includes("activityType")) {
          const response = await route.fetch({ maxRedirects: 0 });
          delivered = response.ok();
          await route.abort("failed");
        } else {
          await route.continue();
        }
      });
      await page.getByRole("button", { name: button, exact: true }).click();
      await expect(page.getByText(/couldn’t confirm the save/)).toBeVisible();
      expect(delivered).toBe(true);
      await expect(page.getByLabel("Distance (optional)")).toBeDisabled();
      await page.unroute("**/activity/**");
      await page.getByRole("button", { name: "Retry save" }).click();
      await expect(page).toHaveURL(/\/activity\/[0-9a-f-]+(?:\?.*)?$/);
    }

    await loseReplyAndRetry("Record activity");
    const id = new URL(page.url()).pathname.split("/").at(-1);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByLabel("Title (optional)").fill("River loop");
    await loseReplyAndRetry("Save changes");
    await expect(page.getByRole("heading", { name: "River loop" })).toBeVisible();
    await page.goto("/export");
    const download = page.waitForEvent("download");
    const trigger = page.getByRole("button", { name: "Download full backup", exact: true });
    await waitForReactHandler(trigger);
    await trigger.click();
    await page.getByRole("dialog", { name: "Download this backup?" })
      .getByRole("button", { name: "Download unencrypted JSON", exact: true }).click();
    const { tables } = JSON.parse(await readFile(await (await download).path(), "utf8")).canonical;
    const records = tables.health_activities.filter((row: { title: string }) =>
      ["River path", "River loop"].includes(row.title));
    expect(records).toMatchObject([{
      id, title: "River loop", duration_seconds: 922, timezone: "America/Toronto",
      original_metrics: { distanceValue: 1.25, distanceUnit: "mi", elevationValue: 72, elevationUnit: "ft" },
    }]);
    const matches = (row: { entity_id: string }) => row.entity_id === id;
    expect(tables.record_versions.filter(matches)).toMatchObject([{
      changed_fields: ["title"], before_data: { title: "River path" }, after_data: { title: "River loop" },
    }]);
    expect(tables.audit_logs.filter(matches)).toHaveLength(2);
  });

  test("keeps a second editor’s draft and requires review before saving a conflict", async ({ page, context }) => {
    await signIn(page, HISTORY_CALENDAR_EMAIL);
    await recordActivity(page, "Woodland route", "2025-07-15T13:15", "42:19");
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByLabel("Title (optional)")).toHaveValue("Woodland route");
    const other = await context.newPage();
    try {
      await other.goto(page.url());
      await other.getByLabel("Title (optional)").fill("Forest route");
      await other.getByLabel("Notes (optional)").fill("My draft note");
      // Exercise the largest app text even when this case runs alone.
      await other.evaluate(() => {
        document.documentElement.dataset.fontSize = "extra-large";
      });
      await page.getByLabel("Title (optional)").fill("Hill route");
      await page.getByLabel("Minutes", { exact: true }).fill("48");
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("heading", { name: "Hill route" })).toBeVisible();
      await other.getByRole("button", { name: "Save changes" }).click();
      const review = other.getByRole("region", { name: /changed while you were editing/ });
      await expect(review).toBeVisible();
      await expect(review.getByRole("radio", { name: /Saved Hill route/ })).toBeVisible();
      const stage = review.getByRole("button", { name: "Review in form" });
      await expect(stage).toBeDisabled();
      await expect(review.getByRole("radio", { name: /Saved 48 min 19 sec/ })).toBeChecked();
      await review.getByRole("radio", { name: /Your draft Forest route/ }).check();
      await expect(stage).toBeEnabled();
      // A fixed bottom navigation bar must not cover the review action.
      await expect.poll(() => stage.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const atBottom = document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 2);
        return rect.top >= 0 && button.contains(atBottom);
      })).toBe(true);
      await stage.click();
      await expect(other.getByLabel("Title (optional)")).toHaveValue("Forest route");
      await expect(other.getByLabel("Minutes", { exact: true })).toHaveValue("48");
      await expect(other.getByLabel("Notes (optional)")).toHaveValue("My draft note");
      await page.reload();
      await expect(page.getByRole("heading", { name: "Hill route" })).toBeVisible();
      await other.getByRole("button", { name: "Save changes" }).click();
      await expect(other.getByRole("heading", { name: "Forest route" })).toBeVisible();
    } finally {
      await other.close();
    }
  });
});

test.describe("manual activity bulk archive", () => {
  test.use({ timezoneId: "America/Toronto" });

  test("rejects a same-count edit in another tab, then archives and restores the reviewed activities", async ({
    page, context, browserName,
  }) => {
    await signIn(page, HISTORY_CALENDAR_EMAIL);
    // The shared account can contain activities from earlier journeys. These
    // dates precede those entries and the late start falls on the next UTC day.
    const minute = browserName === "webkit" ? "42" : "37";
    await recordActivity(page, "Evening trail", `2017-10-07T23:${minute}`, "31:09");
    const first = page.url();
    await recordActivity(page, "Lake path", `2017-10-08T08:${minute}`, "18:24");
    const second = page.url();
    const dialog = page.getByRole("dialog", { name: "Archive every manual activity?" });
    const confirm = dialog.getByRole("button", { name: /^Archive \d+ activities$/ });
    async function openPreview() {
      await page.goto("/history");
      const more = page.getByRole("button", { name: "More History actions" });
      await waitForReactHandler(more);
      await more.click();
      await page.getByRole("button", { name: "Archive all manual activities", exact: true }).click();
      await expect(dialog).toBeVisible();
      const scope = dialog.getByText(/^\d+ manual activities · 2017-10-07 to \d{4}-\d{2}-\d{2}$/);
      await expect(scope).toBeVisible();
      return scope.innerText();
    }

    const reviewed = await openPreview();
    const other = await context.newPage();
    try {
      await other.goto(first);
      const edit = other.getByRole("button", { name: "Edit", exact: true });
      await waitForReactHandler(edit);
      await edit.click();
      await other.getByLabel("Title (optional)").fill("Evening trail loop");
      await other.getByRole("button", { name: "Save changes" }).click();
      await expect(other.getByRole("heading", { name: "Evening trail loop" })).toBeVisible();
      await page.bringToFront();
      await confirm.click();
      await expect(dialog.getByRole("alert")).toContainText(/activities changed.*nothing was archived/i);
      await expect(confirm).toBeDisabled();
      await other.reload();
      await expect(other.getByRole("heading", { name: "Evening trail loop" })).toBeVisible();
    } finally {
      await other.close();
    }

    // An unchanged visible count and date range must still require a new review.
    expect(await openPreview()).toBe(reviewed);
    await confirm.click();
    await expect(page.getByText("Manual activities archived", { exact: true })).toBeVisible();
    // Wait for the committed History refresh before stepping into Archive.
    await expect(dialog).toBeHidden();
    const more = page.getByRole("button", { name: "More History actions" });
    if (await more.getAttribute("aria-expanded") !== "true") await more.click();
    await expect(page.getByRole("button", { name: "Archive all manual activities" })).toHaveCount(0);
    await page.getByRole("link", { name: "Open Archive" }).click();
    const [count, dates] = reviewed.split(" · ");
    const operation = page.locator('[id^="operation-"]').filter({
      hasText: `Archived all ${count} (${dates})`,
    });
    await expect(operation).toHaveCount(1);
    const restore = operation.getByRole("button", { name: "Restore", exact: true });
    await waitForReactHandler(restore);
    await restore.click();
    await expect(operation).toHaveCount(0);
    await page.goto(first);
    await expect(page.getByRole("heading", { name: "Evening trail loop" })).toBeVisible();
    await expect(page.getByText("31 min 9 sec", { exact: true })).toBeVisible();
    await page.goto(second);
    await expect(page.getByRole("heading", { name: "Lake path" })).toBeVisible();
    expect(await openPreview()).toBe(reviewed);
  });
});

test("sample history loads once and can be archived and restored from Settings", async ({ page }) => {
  await signIn(page, "activity-retries.e2e@example.com");
  await page.goto("/settings");
  const load = page.getByRole("button", { name: "Load test data", exact: true });
  const archive = page.getByRole("button", { name: "Archive sample history", exact: true });
  await waitForReactHandler(load);
  await load.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Load Sample History" }).click();
  await expect(archive).toBeVisible({ timeout: 30_000 });
  await archive.click();
  await expect(dialog.getByText(/workouts? ·/)).toBeVisible();
  await dialog.getByRole("button", { name: "Archive sample history" }).click();
  await expect(load).toBeVisible({ timeout: 30_000 });
  await page.goto("/archive");
  const operation = page.locator('[id^="operation-"]').filter({
    hasText: /Archived \d+ sample workouts and linked records/,
  });
  await expect(operation).toHaveCount(1);
  const restore = operation.getByRole("button", { name: "Restore", exact: true });
  await waitForReactHandler(restore);
  await restore.click();
  await expect(operation).toHaveCount(0);
  await page.goto("/settings");
  await expect(archive).toBeVisible();
});
