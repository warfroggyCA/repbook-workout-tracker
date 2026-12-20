import { expect, test, type Page } from "@playwright/test";
import { REST_TIMER_STORAGE_KEY } from "@/lib/rest-timer";
import {
  openNativeDetails,
  waitForEquipmentSelectionsToSettle,
  waitForHydratedReactHandler,
  waitForHydratedServerAction,
} from "../helpers/react-readiness";

async function storedWorkout(page: Page) {
  const response = await page.request.get("/api/acceptance/simulation-state");
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.status).toBe("ok");
  expect(body.state.digest).toMatch(/^[a-f0-9]{64}$/);
  return body.state;
}

async function deviceState(page: Page) {
  return page.evaluate(() => JSON.stringify([localStorage, sessionStorage].map((store) =>
    Object.keys(store).sort().map((key) => [key, store.getItem(key)]))));
}

async function restIdentity(page: Page) {
  return page.evaluate((key) => {
    const timer = JSON.parse(localStorage.getItem(key) ?? "null");
    return timer && [timer.generationId, timer.endsAt, timer.phase];
  }, REST_TIMER_STORAGE_KEY);
}

test("a shorter workout is a local preview, including offline and during rest", async ({ page }, info) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("owner@example.com");
  await page.screenshot({ animations: "disabled", path: info.outputPath("demo-login.png") });
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  await waitForHydratedReactHandler(resume);
  await expect(page.getByTestId("resume-up-next")).toContainText("Plan · 8–12 reps · 100 lb");
  await resume.click();
  await expect(page).toHaveURL(/\/session\//);
  await waitForEquipmentSelectionsToSettle(page);
  const trigger = page.getByRole("button", { name: /Preview a shorter workout/ });
  const weight = page.getByTestId("current-exercise-card").getByLabel("Total added plate weight", { exact: true });
  const dialog = page.getByRole("dialog", { name: "Preview a shorter workout" });
  const result = dialog.getByTestId("rehearsal-result");
  const done = dialog.getByRole("button", { name: "Return to workout" });
  await expect(weight).toHaveValue("100");
  await waitForHydratedReactHandler(trigger);
  await page.waitForLoadState("networkidle");
  const before = await storedWorkout(page);
  const location = page.url();
  let requests = 0;
  const countRequest = () => { requests++; };
  page.on("request", countRequest);
  const initial = await deviceState(page);
  await trigger.click();
  await expect(result).toHaveAttribute("data-status", "shorter");
  await expect(result).toContainText("Left out");
  await page.screenshot({ animations: "disabled", path: info.outputPath("shorter.png") });
  for (const minutes of [5, 30, 45, 15]) {
    await dialog.getByRole("button", { name: minutes + " minutes", exact: true }).click();
    await expect(result).toHaveAttribute("data-status", minutes === 5 ? "no_fit" : minutes === 15 ? "shorter" : "fits");
  }
  await dialog.getByText("Busy equipment", { exact: true }).first().click();
  const busy = dialog.getByRole("checkbox", { name: /Lat Pulldown/ });
  await busy.check();
  await expect(result).toHaveAttribute("data-status", "no_fit");
  await expect(result.locator('[data-code="busy"]')).toBeVisible();
  await page.screenshot({ animations: "disabled", path: info.outputPath("station.png") });
  await busy.uncheck();
  await dialog.getByLabel("Minutes left").fill("0");
  await expect(result).toHaveAttribute("data-status", "invalid");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(weight).toHaveValue("100");
  expect(await deviceState(page) === initial).toBe(true);
  page.off("request", countRequest);
  expect(requests).toBe(0);

  const original = page.viewportSize()!;
  await weight.fill("135");
  await weight.blur();
  await expect(page.getByTestId("current-set-entry")).toContainText("135 lb of added plates in total");
  await page.context().setOffline(true);
  const edited = await deviceState(page);
  await trigger.click();
  await expect(result).toHaveAttribute("data-status", "shorter");
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 844 });
    await page.evaluate((large) => { document.documentElement.style.fontSize = large ? "20px" : ""; }, width === 320);
    await expect(done).toBeInViewport({ ratio: 0.99 });
    expect(await dialog.evaluate((node) =>
      node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().width <= innerWidth)).toBe(true);
    await page.screenshot({ animations: "disabled", path: info.outputPath("preview-" + width + ".png") });
  }
  await page.setViewportSize(original);
  await done.click();
  await expect(trigger).toBeFocused();
  await expect(weight).toHaveValue("135");
  expect(await deviceState(page) === edited).toBe(true);
  await weight.fill("");
  await weight.blur();
  const cleared = await deviceState(page);
  await trigger.click();
  await done.click();
  await expect(weight).toHaveValue("");
  expect(await deviceState(page) === cleared).toBe(true);
  expect(page.url()).toBe(location);
  await page.context().setOffline(false);
  expect(await storedWorkout(page)).toEqual(before);

  const details = page.getByTestId("current-exercise-card").getByTestId("active-exercise-details");
  await openNativeDetails(details);
  await details.getByRole("button", { name: "Record pain", exact: true }).click();
  await trigger.click();
  await expect(result).toHaveAttribute("data-status", "blocked");
  await expect(result.locator('[data-code="hold"]')).toBeVisible();
  await done.click();
  await details.getByRole("button", { name: "Clear pain flag", exact: true }).click();
  await details.locator(":scope > summary").click();
  await weight.fill("100");
  await page.context().setOffline(true);
  await page.getByTestId("active-log-set").click();
  await expect(page.getByTestId("rest-cockpit")).toHaveAttribute("data-rest-phase", "running");
  await trigger.click();
  await expect(result.locator('[data-code="save_pending"]')).toBeVisible();
  await dialog.getByLabel("Minutes left").fill("23");
  await page.context().setOffline(false);
  await expect(result).toHaveAttribute("data-status", /shorter|fits/);
  await expect(dialog.getByLabel("Minutes left")).toHaveValue("23");
  await done.click();
  await expect(page.getByTestId("current-exercise-card").locator('[data-set-row-state="saved"]')).toHaveCount(1);
  await waitForEquipmentSelectionsToSettle(page);
  const rest = await restIdentity(page);
  expect(rest?.[2]).toBe("running");
  await trigger.click();
  await expect(result).toHaveAttribute("data-status", /shorter|fits/);
  await dialog.getByText("How time is estimated").click();
  await expect(dialog.getByText("Rest in progress")).toBeVisible();
  await done.click();
  expect(await restIdentity(page)).toEqual(rest);

  // A real adjustment from another tab must invalidate the open preview.
  const other = await page.context().newPage();
  await other.goto(page.url());
  const extend = other.getByRole("button", { name: "Increase rest by 15 seconds" });
  await waitForHydratedReactHandler(extend);
  await trigger.click();
  await expect(result).toHaveAttribute("data-status", /shorter|fits/);
  await dialog.getByLabel("Minutes left").fill("31");
  await extend.click();
  await expect(result).toHaveAttribute("data-status", "stale");
  await dialog.getByRole("button", { name: "Update preview" }).click();
  await expect(dialog.getByLabel("Minutes left")).toHaveValue("31");
  await expect(result).toHaveAttribute("data-status", "fits");
  await done.click();
  await other.close();
  await expect(page.getByTestId("rest-cockpit")).toHaveAttribute("data-rest-phase", "running");
});

test("Coach keeps missed targets and links every matching workout", async ({ page }, info) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/coach");
  await page.getByText("Past decisions and details", { exact: true }).click();
  const comparison = page.getByRole("region", { name: "After a weight change" });
  await expect(comparison).toContainText("100 lb target");
  await expect(comparison).toContainText("105 lb target");
  await expect(comparison).toContainText("9 of 9");
  await expect(comparison).toContainText("6 of 9");
  await expect(comparison).toContainText("3 below target");
  await comparison.getByRole("heading", { name: "After a weight change" }).evaluate((node) =>
    node.scrollIntoView({ block: "start", behavior: "instant" }));
  await page.screenshot({ animations: "disabled", path: info.outputPath("comparison.png") });
  await comparison.getByText("View 6 workouts in History").click();
  const sources = comparison.locator("details[open] a");
  await expect(sources).toHaveCount(6);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
  expect(await comparison.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const links = await sources.evaluateAll((nodes) => nodes.map((node) => (node as HTMLAnchorElement).href));
  expect(new Set(links).size).toBe(6);
  const sourcePage = await page.context().newPage();
  for (const link of links.slice(1)) {
    expect(new URL(link).origin).toBe(new URL(page.url()).origin);
    const response = await sourcePage.goto(link);
    expect(response?.ok()).toBe(true);
    await expect(sourcePage.getByRole("main")).toContainText("Training bar squat");
  }
  await sourcePage.close();
  const source = new URL(links[0]);
  const anchor = "recommendation-" + source.searchParams.get("recommendationId");
  await sources.first().click();
  await expect(page.getByRole("main")).toContainText("Training bar squat");
  await expect(page).toHaveURL(/\/history\/[^?]+\?.*returnTo=review/);
  await page.getByRole("button", { name: "Back to review", exact: true }).click();
  await expect(page).toHaveURL("/coach#" + anchor);
  const outcome = comparison.locator("li[id]").first();
  await expect(outcome).toHaveAttribute("id", anchor);
  await expect(outcome).toBeFocused();
  await expect(outcome).toBeInViewport();
  await page.reload();
  await expect(outcome).toBeVisible();
  await page.goto("/coach#recommendation-00000000-0000-4000-8000-000000000011");
  await expect(page.getByText(/This decision is no longer in the list/)).toBeFocused();
});

test("Recovery reviews a real offline copy without sending or discarding it on cancel", async ({ page }, info) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  await waitForHydratedReactHandler(resume);
  await resume.click();
  await expect(page).toHaveURL(/\/session\//);
  await waitForEquipmentSelectionsToSettle(page);
  const recovery = await page.context().newPage();
  await recovery.goto("/recovery");
  const hub = recovery.getByRole("region", { name: "Unfinished saves on this device" });
  await expect(hub).toContainText("No unfinished saves found here.");
  const before = await storedWorkout(page);
  await page.context().setOffline(true);
  await page.getByRole("button", { name: "Speak or type a note", exact: true }).click();
  const note = page.getByRole("dialog", { name: /Add a training note/ });
  await note.locator("textarea").fill("Synthetic offline note for this workout");
  await note.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(note).toBeHidden();
  await expect(hub).toContainText("On this device");
  const button = hub.getByRole("button", { name: /Review .*note/ });
  await button.click();
  const dialog = recovery.getByRole("dialog");
  await expect(dialog).toContainText("Synthetic offline note for this workout");
  const discard = dialog.getByRole("button", { name: "Discard…", exact: true });
  await discard.click();
  await dialog.getByRole("button", { name: "Keep copy" }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(button).toBeFocused();
  await expect(hub).not.toContainText("Synthetic offline note");
  await recovery.screenshot({ animations: "disabled", path: info.outputPath("device-saves.png") });
  await button.click();
  await discard.click();
  await dialog.getByRole("button", { name: "Discard copy" }).click();
  await expect(hub).toContainText("Device copy discarded");
  await expect(button).toHaveCount(0);
  await page.getByRole("button", { name: "Speak or type a note", exact: true }).click();
  await note.locator("textarea").fill("A different synthetic note to save");
  await note.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(note).toBeHidden();
  await button.click();
  await expect(dialog).toContainText("A different synthetic note to save");
  await page.context().setOffline(false);
  await expect(dialog).toContainText("This copy changed");
  await expect(discard).toHaveCount(0);
  await expect.poll(async () => (await storedWorkout(page)).counts.contextual_notes)
    .toBe(before.counts.contextual_notes + 1);
  await expect(button).toHaveCount(0);
  await recovery.close();
});

test("keeping copies closes Recovery and cancels a queued discard from another Settings tab", async ({ page, context }) => {
  await page.goto("/sign-in");
  await expect(page.getByRole("textbox", { name: "Email" })).toHaveValue("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  const add = page.getByTestId("today-add-menu-trigger");
  await waitForHydratedReactHandler(add);
  const recovery = await context.newPage();
  await recovery.goto("/recovery");
  const hub = recovery.getByRole("region", { name: "Unfinished saves on this device" });
  await expect(hub).toContainText("No unfinished saves found here.");

  await page.bringToFront();
  await add.click();
  await page.getByRole("button", { name: "Add training note", exact: true }).click();
  const composer = page.getByRole("dialog", { name: "Add a training note" });
  const marker = "Synthetic sign-out check " + crypto.randomUUID();
  await composer.locator("textarea").fill(marker);
  await context.setOffline(true);
  await composer.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(composer).toBeHidden();
  await expect(hub).toContainText("On this device");

  // Hold this one real device entry across reconnect. Leave its identity and note untouched.
  const key = "workout-tracker:contextual-note-outbox:v1";
  const held = await page.evaluate(({ key, marker }) => {
    const queue = JSON.parse(localStorage.getItem(key) ?? "null");
    const entry = queue?.entries?.[0];
    if (queue?.entries?.length !== 1 || entry?.payload?.body !== marker) throw new Error("Expected one test copy");
    entry.status = "needs_attention";
    entry.nextAttemptAtISO = null;
    localStorage.setItem(key, JSON.stringify(queue));
    window.dispatchEvent(new CustomEvent("contextual-note-outbox-change", { detail: { ownerId: entry.ownerId } }));
    return { clientKey: entry.clientKey, payloadHash: entry.payloadHash };
  }, { key, marker });
  await expect(hub).toContainText("Needs attention");
  await context.setOffline(false);
  // WebKit may refresh Today as connectivity returns. Leave it open and
  // sign out independently of that navigation.
  const settings = await context.newPage();
  await settings.goto("/settings");
  const signOut = settings.getByRole("button", { name: "Sign out", exact: true });
  await waitForHydratedReactHandler(signOut);

  await recovery.bringToFront();
  const review = hub.getByRole("button", { name: /Review .*note/ });
  await review.click();
  const dialog = recovery.getByRole("dialog");
  await dialog.getByRole("button", { name: "Discard…", exact: true }).click();
  const discard = recovery.getByRole("button", { name: "Discard copy", exact: true });
  await expect(discard).toBeEnabled();
  await expect(dialog.getByText(marker, { exact: true })).toBeVisible();

  // Delay an already-confirmed bulk discard under a real cross-tab lock.
  // Closing the old dialog alone cannot stop a callback waiting on the lock.
  const otherSettings = await context.newPage();
  await otherSettings.goto("/settings");
  const otherSignOut = otherSettings.getByRole("button", { name: "Sign out", exact: true });
  await waitForHydratedReactHandler(otherSignOut);
  await otherSignOut.click();
  await recovery.evaluate(async (key) => {
    const { ownerId } = JSON.parse(localStorage.getItem(key)!);
    const name = "workout-tracker:workout-command-delivery:" + ownerId.toLowerCase();
    await new Promise<void>((resolve, reject) => {
      void navigator.locks.request(name, () => new Promise<void>((release) => {
        window.addEventListener("release-delivery", () => release(), { once: true });
        resolve();
      })).catch(reject);
    });
  }, key);
  await otherSettings.getByRole("button", { name: "Discard listed copies and sign out", exact: true }).click();
  await expect(otherSettings.getByRole("button", { name: "Discarding copies…" })).toBeDisabled();

  await settings.bringToFront();
  await signOut.click();
  await expect(settings.getByRole("list", { name: "Saved device work" })).toContainText("Contextual notes: 1 copy needing attention");
  await settings.getByRole("button", { name: "Sign out and keep copies", exact: true }).click();
  await expect(settings).toHaveURL(/\/sign-in$/);
  await page.bringToFront();
  await expect(page.getByRole("link", { name: "Sign in again", exact: true })).toBeVisible();
  await expect(page.getByTestId("today-add-menu-trigger")).toHaveCount(0);
  await recovery.bringToFront();
  await expect(recovery.getByRole("link", { name: "Sign in again", exact: true })).toBeVisible();
  await expect(recovery.getByText(marker, { exact: true })).toHaveCount(0);
  await expect(discard).toHaveCount(0);
  await expect(review).toHaveCount(0);
  await otherSettings.bringToFront();
  await expect(otherSettings.getByRole("link", { name: "Sign in again", exact: true })).toBeVisible();
  await recovery.evaluate(async (key) => {
    const { ownerId } = JSON.parse(localStorage.getItem(key)!);
    const name = "workout-tracker:workout-command-delivery:" + ownerId.toLowerCase();
    window.dispatchEvent(new Event("release-delivery"));
    // Wait behind the stale request so the copy check cannot win a race.
    await navigator.locks.request(name, () => {});
  }, key);
  await expect(otherSettings).toHaveURL(/\/settings$/);
  expect(await recovery.evaluate(({ key, held, marker }) => {
    const entry = JSON.parse(localStorage.getItem(key) ?? "null")?.entries?.[0];
    return entry?.clientKey === held.clientKey && entry.payloadHash === held.payloadHash && entry.payload.body === marker;
  }, { key, held, marker })).toBe(true);
  await recovery.close();
});

async function openSignOut(page: Page) {
  await page.goto("/sign-in");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await waitForHydratedReactHandler(page.getByTestId("today-add-menu-trigger"));
  await page.goto("/settings");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await waitForHydratedReactHandler(signOut);
  return signOut;
}

test("an interrupted sign-out keeps private controls closed and can be retried", async ({ page }) => {
  const signOut = await openSignOut(page);
  let attempts = 0;
  await page.route("**/settings", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) {
      attempts += 1;
      if (attempts === 1) return route.abort("failed");
    }
    await route.continue();
  });
  await signOut.click();
  await expect(page.getByRole("heading", { name: "Sign-out not confirmed" })).toBeVisible();
  expect(attempts).toBe(1);
  await expect(signOut).toHaveCount(0);
  await expect(page.getByRole("navigation")).toHaveCount(0);
  // A local close alone must never be mistaken for a server sign-out.
  const status = async () => (await page.request.get("/api/acceptance/simulation-state")).status();
  expect(await status()).toBe(200);
  await page.getByRole("button", { name: "Retry sign-out", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(attempts).toBe(2);
  expect(await status()).toBe(401);
});

test("a stalled sign-out requires a fresh page and an explicit retry", async ({ page }) => {
  const signOut = await openSignOut(page);
  let attempts = 0;
  let unblock!: () => void;
  const held = new Promise<void>((resolve) => { unblock = resolve; });
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) {
      attempts += 1;
      if (attempts === 1) {
        await held;
        await route.abort("failed").catch(() => {});
        return;
      }
    }
    await route.continue();
  });
  try {
    await signOut.click();
    await expect(page.getByRole("status").filter({ hasText: "Signing out…" })).toBeVisible();
    await expect(signOut).toHaveCount(0);
    const link = page.getByRole("link", { name: "Continue sign-out" });
    await expect(link).toBeVisible({ timeout: 30_000 });
    await link.click();
    await expect(page).toHaveURL(/\/sign-in\?retry=sign-out#\d+$/);
    const retry = page.getByRole("button", { name: "Retry sign-out", exact: true });
    await expect(retry).toBeVisible();
    expect(attempts).toBe(1);
    expect((await page.request.get("/api/acceptance/simulation-state")).status()).toBe(200);
    await retry.click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect(attempts).toBe(2);
    expect((await page.request.get("/api/acceptance/simulation-state")).status()).toBe(401);
  } finally {
    unblock();
  }
});

test("Resume stays under the pointer while the saved text size loads", async ({ page }) => {
  await page.goto("/sign-in");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/settings");
  const largest = page.getByRole("radio", { name: /Extra large/ });
  await waitForHydratedReactHandler(largest);
  if (!(await largest.isChecked())) {
    await largest.click();
    await expect(page.getByText("Saved to your profile.", { exact: true })).toBeVisible();
  }
  const savedSize = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);

  // Hold the JS chunks until a press has started on the server-rendered link.
  // The first paint must use the signed-in profile, even with stale device storage.
  await page.evaluate(() => localStorage.setItem("workout-font-size", "compact"));
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  const chunks = /\/_next\/static\/.*\.js(\?|$)/;
  await page.route(chunks, async (route) => {
    await scripts;
    await route.continue();
  });
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  try {
    await page.goto("/today", { waitUntil: "commit" });
    await expect(resume).toBeVisible();
    const href = await resume.getAttribute("href");
    expect(href).toMatch(/^\/session\/[0-9a-f-]+$/);
    const press = await resume.evaluate(async (target) => {
      // WebKit can defer document.fonts.ready until deferred scripts load.
      const { fontSize, fontWeight, fontFamily } = getComputedStyle(target);
      // Loading the whole stack also requires optional local fallbacks such as Arial.
      const [primaryFamily] = fontFamily.split(",");
      const faces = await document.fonts.load(
        `${fontWeight} ${fontSize} ${primaryFamily}`,
        "Resume workout",
      );
      if (faces.length === 0) throw new Error("Resume did not match the app font.");
      const { x, y, width, height } = target.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, size: getComputedStyle(document.documentElement).fontSize };
    });
    await page.mouse.move(press.x, press.y);
    await page.mouse.down();
    release();
    await waitForHydratedReactHandler(resume);
    await expect(page.locator("html")).toHaveAttribute("data-font-size", "extra-large");
    const stillOverButton = await resume.evaluate((target, position) =>
      target.contains(document.elementFromPoint(position.x, position.y)), press);
    await page.mouse.up();
    expect({ size: press.size, stillOverButton }).toEqual({ size: savedSize, stillOverButton: true });
    await expect(page).toHaveURL(href!);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("practice keeps an independent handheld set through save, rest and reload", async ({ page }) => {
  await page.goto("/sign-in");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  const resume = page.getByRole("button", { name: "Resume workout", exact: true });
  await waitForHydratedReactHandler(resume);
  await resume.click();
  await expect(page).toHaveURL(/\/session\//);
  await waitForEquipmentSelectionsToSettle(page);
  await expect(page.getByText("Practice mode · Local sample workouts only")).toBeVisible();
  const curl = page.locator('section[id^="exercise-"]').filter({ has: page.getByRole("heading", { name: "Dumbbell Curl", exact: true }) });
  await curl.getByTestId("exercise-swipe-surface").click();
  await expect(page.getByTestId("sticky-viewed-exercise")).toHaveText("Dumbbell Curl");
  const field = curl.getByLabel("Weight per dumbbell", { exact: true });
  await expect(field).toHaveValue("20");
  await expect(curl.getByTestId("last-comparable")).toContainText("20 lb × 7 reps");
  await expect(curl.getByTestId("rep-default-source")).toContainText("12 reps · top of plan range");
  await field.fill("30");
  await curl.getByLabel("Reps", { exact: true }).fill("9");
  await expect(curl.getByTestId("rep-default-source")).toHaveCount(0);
  await page.context().setOffline(true);
  await curl.getByTestId("inline-log-set").click();
  const rest = page.getByTestId("rest-cockpit");
  await expect(rest).toHaveAttribute("data-rest-phase", "running");
  await expect(rest).toContainText(/Dumbbell Curl, set 2/i);
  await expect(curl).toHaveAttribute("data-current-set", "true");
  const original = await restIdentity(page);
  await page.context().setOffline(false);
  await expect(curl.locator('[data-set-row-state="saved"]')).toHaveCount(1);
  expect(await restIdentity(page)).toEqual(original);
  await page.reload();
  await expect(rest).toContainText(/Dumbbell Curl, set 2/i);
  await page.getByRole("button", { name: "End rest", exact: true }).click();
  await expect(rest).toHaveCount(0);
  await expect(curl).toHaveAttribute("data-current-set", "true");
  await expect(field).toHaveValue("30");
  await expect(curl.getByTestId("rep-default-source")).toContainText("9 reps · previous set here");
  await expect(curl.getByText("Dumbbell Curl · set 3", { exact: true })).toBeVisible();
  await page.getByTestId("active-log-set").click();
  await expect(rest).toContainText(/Dumbbell Curl, set 3/i);

  const raise = page.locator('section[id^="exercise-"]').filter({ has: page.getByRole("heading", { name: "Dumbbell Lateral Raise", exact: true }) });
  await raise.getByTestId("exercise-swipe-surface").click();
  const warmup = raise.getByRole("checkbox", { name: "Mark Easy preparation complete" });
  await expect(warmup).toBeDisabled();
  await expect(raise).toContainText("Check the last recorded weight before logging");
  await raise.getByRole("button", { name: "End rest to start warm-up" }).click();
  // The delayed dismissal of the rest confirmation must not close the card.
  await expect(rest).toHaveCount(0);
  await expect(warmup).toBeVisible();
  await expect(page.getByTestId("sticky-viewed-exercise")).toHaveText("Dumbbell Lateral Raise");
  await expect(page.getByRole("button", { name: "Show Dumbbell Curl, Set 3" })).toBeVisible();
  await warmup.click();
  const oldWeight = raise.getByLabel("Weight per dumbbell", { exact: true });
  await expect(oldWeight).toHaveValue("");
  await openNativeDetails(raise.getByTestId("previous-comparable-set"));
  const before = await storedWorkout(page);
  await raise.getByRole("button", { name: "Confirm and use 10 lb per dumbbell" }).click();
  await expect(oldWeight).toHaveValue("10");
  expect(await storedWorkout(page)).toEqual(before);
  await oldWeight.fill("");
  await expect(raise.getByRole("button", { name: /Confirm and use/ })).toHaveCount(0);
  await oldWeight.fill("15");
  await raise.getByTestId("inline-log-set").click();
  await expect(rest).toContainText(/Dumbbell Lateral Raise, set 2/i);
  await expect(raise.locator('[data-set-row-state="saved"]')).toHaveCount(1);
  await expect(oldWeight).toHaveValue("15");
  const pulldown = page.locator('section[id^="exercise-"]').filter({
    has: page.getByRole("heading", { name: "Wide-Grip Lat Pulldown", exact: true }),
  });
  await pulldown.getByTestId("exercise-swipe-surface").click();
  const reps = pulldown.getByLabel("Reps", { exact: true });
  await reps.fill("8");
  await page.getByRole("button", { name: "End rest", exact: true }).click();
  await expect(rest).toHaveCount(0);
  await expect(page.getByTestId("sticky-viewed-exercise")).toHaveText("Wide-Grip Lat Pulldown");
  await expect(reps).toBeVisible();
  await expect(reps).toHaveValue("8");
  await page.getByRole("button", { name: "Show Dumbbell Lateral Raise, Set 2" }).click();
  await expect(page.getByTestId("sticky-current-exercise")).toHaveText("Dumbbell Lateral Raise");
  await expect(oldWeight).toHaveValue("15");
});

test("practice confirms large groups, reviews every member and flags conflicting notes", async ({ page }, info) => {
  await page.goto("/sign-in");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await page.goto("/program/edit");
  await expect(page.getByText(/Practice mode · Local sample workouts only/)).toBeVisible();
  const saved = page.getByText("All changes saved", { exact: true }).first();
  await expect(saved).toBeVisible();
  const first = page.locator("[data-program-slot-index='0']");
  if (!await first.locator("article").count()) await first.getByRole("button", { name: /^Exercise 1 / }).click();
  await first.getByLabel("Exercise notes").fill("Standalone exercise. Use a slow tempo.");
  await expect(saved).toBeVisible();
  for (const name of ["Push-Up", "Glute Bridge", "Dead Bug", "Bird Dog", "Bodyweight Squat"]) {
    await page.getByRole("button", { name: "Add exercise", exact: true }).click();
    const picker = page.getByRole("dialog", { name: /Add exercise to/ });
    await picker.getByLabel("Search exercise library").fill(name);
    await picker.getByRole("button", { name: "View details for " + name, exact: true }).click();
    await picker.getByRole("button", { name: "Add exercise", exact: true }).click();
    await expect(saved).toBeVisible();
  }
  await page.getByRole("button", { name: "Group exercises" }).click();
  const select = page.getByRole("checkbox", { name: /^Select / });
  const make = page.getByRole("button", { name: "Make superset" });
  for (let i = 0; i < 3; i++) await select.nth(i).check();
  await expect(make).toBeEnabled();
  await select.nth(3).check();
  await expect(make).toBeDisabled();
  const approve = page.getByRole("checkbox", { name: "Group all 4 exercises together" });
  await approve.check();
  await select.nth(2).uncheck();
  await select.nth(2).check();
  await expect(approve).not.toBeChecked();
  await expect(make).toBeDisabled();
  await approve.check();
  for (let i = 4; i < 7; i++) await select.nth(i).check();
  await expect(make).toBeDisabled();
  await page.getByRole("checkbox", { name: "Group all 7 exercises together" }).check();
  await make.click();
  const conflict = page.getByText(/Wide-Grip Lat Pulldown is grouped but its notes suggest/);
  await expect(conflict).toBeVisible();
  await expect(saved).toBeVisible();
  await page.reload();
  await expect(conflict).toBeVisible();
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Check Program", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Check large groups before publishing" })).toBeVisible();
  const group = page.getByTestId("group-change");
  await expect(group).toContainText("7 exercises · 3 rounds");
  await expect(group).toContainText("0s between exercises · 90s after each round");
  await expect(group).toContainText(/1\. Wide-Grip Lat Pulldown.*2\. Dumbbell Curl.*3\. Dumbbell Lateral Raise.*4\. Push-Up.*5\. Glute Bridge.*6\. Dead Bug.*7\. Bird Dog/s);
  await expect(group).not.toContainText("Bodyweight Squat");
  await expect(conflict).toBeVisible();
  const publish = page.getByRole("button", { name: "Publish future Program" });
  await expect(publish).toBeDisabled();
  const { draft } = await (await page.request.get("/api/program/draft")).json();
  expect(draft.document.days[0].exercises[7].supersetKey).toBeNull();
  expect(draft.document.days[0].exercises[0].notes).toBe("Standalone exercise. Use a slow tempo.");
  const denied = await page.request.post("/api/program/draft/publish", {
    headers: { origin: new URL(page.url()).origin },
    data: { draftId: draft.id, expectedRevision: draft.revision, reviewHash: draft.reviewHash },
  });
  expect(denied.status()).toBe(409);
  const confirm = page.getByRole("checkbox", { name: /I checked the changed groups/ });
  await confirm.check();
  await expect(publish).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Ready to publish" })).toBeVisible();
  await group.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("group-review.png") });
  await page.reload();
  await page.getByRole("tab", { name: "Review", exact: true }).click();
  await expect(confirm).not.toBeChecked();
  await expect(publish).toBeDisabled();
  await confirm.check();
  await publish.click();
  await expect(page.getByText("Future Program published", { exact: true })).toBeVisible();
});
