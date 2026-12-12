import { expect, test } from "@playwright/test";
import { installNextDevelopmentRefreshControl, waitForHydratedServerAction } from "../helpers/react-readiness";

test.beforeEach(async ({ page }) => {
  const refresh = await installNextDevelopmentRefreshControl(page);
  refresh.freeze();
});

test("plays reduced-motion guidance when readiness arrives at completion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await page.goto("/program");
  // Reproduce WebKit's readiness/completion ordering in either engine while
  // keeping real media playback as the clock. Generic resume must not consume
  // an ended clip before its completion handler can advance the guidance.
  await page.evaluate(() => {
    const readinessBeforeCompletion = (event: Event) => {
      if (event.target instanceof HTMLVideoElement && event.target.ended) {
        event.target.dispatchEvent(new Event("canplay"));
      }
    };
    document.addEventListener("timeupdate", readinessBeforeCompletion, true);
    document.addEventListener("ended", readinessBeforeCompletion, true);
  });
  await page.getByRole("button", { name: "View Incline Dumbbell Curl form", exact: true }).click();
  const player = page.getByTestId("froggy-player");
  // Opening an exercise does not guarantee its video is in the viewport.
  // Offscreen previews intentionally pause, including with reduced motion.
  await player.scrollIntoViewIfNeeded();
  await expect(player.locator("[data-form-banner]")).toBeInViewport();
  await expect.poll(() => player.locator("video").evaluate((v: HTMLVideoElement) => ({
    readyState: v.readyState, networkState: v.networkState, time: v.currentTime, paused: v.paused,
    duration: v.duration, error: v.error?.message ?? null, source: v.currentSrc,
  })), { timeout: 30_000 }).toMatchObject({ readyState: 4, error: null, paused: false });
  await expect(player.locator("video")).toHaveAttribute("src", /steady\.mp4$/);
  await player.locator("video").evaluate((video: HTMLVideoElement) => {
    const position = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => position.get!.call(video),
      set: (value: number) => {
        if (value === 0) video.dataset.zeroSeeks = String(Number(video.dataset.zeroSeeks ?? 0) + 1);
        position.set!.call(video, value);
      },
    });
  });
  const samples: unknown[] = [];
  const events: unknown[] = [];
  await page.exposeFunction("recordSyntheticMediaEvent", (event: unknown) => {
    events.push(event);
    if (events.length > 80) events.shift();
  });
  await player.locator("video").evaluate((video: HTMLVideoElement) => {
    for (const name of ["loadedmetadata", "canplay", "ended", "pause", "play", "playing", "waiting", "seeking", "seeked", "error"]) {
      video.addEventListener(name, (event) => {
        if (!event.isTrusted) return;
        const record = (window as unknown as { recordSyntheticMediaEvent: (event: unknown) => Promise<void> }).recordSyntheticMediaEvent;
        void record({ name, time: video.currentTime, paused: video.paused, ended: video.ended, readyState: video.readyState }).catch(() => {});
      }, true);
    }
  });
  try {
    await expect.poll(async () => {
      const sample = await player.evaluate(element => {
        const video = element.querySelector("video")!;
        const rect = video.getBoundingClientRect();
        return {
          cue: element.querySelector("[data-form-banner]")?.textContent?.trim() ?? "",
          time: video.currentTime, duration: video.duration,
          paused: video.paused, ended: video.ended, seeking: video.seeking,
          readyState: video.readyState, networkState: video.networkState,
          errorCode: video.error?.code ?? null, hidden: document.hidden,
          inViewport: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
        };
      });
      samples.push(sample);
      if (samples.length > 60) samples.shift();
      return sample.cue;
    }, { timeout: 30_000 }).toMatch(/^AVOID/);
  } catch (error) {
    console.error("Synthetic isolated playback samples", JSON.stringify({ samples, events }));
    throw error;
  }
  // A fresh resource begins at zero without an explicit decoder seek.
  await expect(player.locator("video")).not.toHaveAttribute("data-zero-seeks");
});

test("cycles every supported form through Avoid and back to Do during natural playback", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await page.goto("/program");
  // Review one visible preview at a time, as in the normal form-viewing flow.
  // Keep CI media workload comparable to one-exercise viewing.
  await page.setViewportSize({ width: 1100, height: 900 });
  let reviewed = 0;
  for (let day = 1; day <= 6; day++) {
    await page.getByRole("tab", { name: `Day ${day}`, exact: true }).click();
    const triggers = page.getByRole("button", { name: /^View .+ form$/ });
    const names = await triggers.evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")!));
    for (const [index, name] of names.entries()) {
      await test.step(name, async () => {
        // Multiple catalog entries may share the same disclosed demonstration.
        await triggers.nth(index).click();
        const panel = page.getByTestId("froggy-inline-preview");
        await expect(panel).toHaveCount(1);
        await panel.scrollIntoViewIfNeeded();
        const banner = panel.locator("[data-form-banner]");
        await expect(banner, name).toBeVisible();
        // Preserve bounded synthetic playback evidence when CI alone stalls.
        // Keep the natural-playback assertions and their timeouts unchanged.
        const samples: unknown[] = [];
        const sampleCue = async () => {
          const sample = await panel.evaluate((element) => {
            const video = element.querySelector("video")!;
            const rect = video.getBoundingClientRect();
            return {
              cue: element.querySelector("[data-form-banner]")?.textContent?.trim() ?? "",
              time: video.currentTime, duration: video.duration,
              paused: video.paused, ended: video.ended, seeking: video.seeking,
              readyState: video.readyState, networkState: video.networkState,
              errorCode: video.error?.code ?? null,
              hidden: document.hidden,
              inViewport: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
            };
          });
          samples.push(sample);
          if (samples.length > 60) samples.shift();
          return sample.cue;
        };
        try {
          await expect.poll(sampleCue, { message: `${name}: Avoid`, timeout: 30_000 }).toMatch(/^AVOID/);
          await expect.poll(sampleCue, { message: `${name}: return to Do`, timeout: 20_000 }).toMatch(/^DO/);
        } catch (error) {
          console.error("Synthetic playback samples", name, JSON.stringify(samples));
          throw error;
        }
        await panel.getByRole("button", { name: "Close form preview", exact: true }).click();
        await expect(panel).toHaveCount(0);
      });
    }
    reviewed += names.length;
  }
  expect(reviewed).toBe(23);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("tab", { name: "Day 2", exact: true }).click();
  await page.getByRole("button", { name: "View Barbell Overhead Press form", exact: true }).click();
  await page.getByRole("button", { name: "Expand form preview", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Barbell Overhead Press · Form" });
  const banner = dialog.locator("[data-form-banner]");
  await expect.poll(() => banner.innerText(), { timeout: 30_000 }).toMatch(/^AVOID/);
  await dialog.getByRole("button", { name: "Pause form animation" }).click();
  const pausedCue = await banner.innerText();
  await page.waitForTimeout(1200);
  expect(await banner.innerText()).toBe(pausedCue);
  await dialog.getByRole("button", { name: "Resume form animation" }).click();
  await expect.poll(() => banner.innerText(), { timeout: 20_000 }).toMatch(/^DO/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `output/playwright/workout-field-fixes/overhead-${test.info().project.name}.png` });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("scrubbing to the end preserves the tip and explicit pause before replay", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await page.goto("/program");
  await page.getByRole("button", { name: "View Incline Dumbbell Curl form", exact: true }).click();
  const player = page.getByTestId("froggy-player");
  await player.scrollIntoViewIfNeeded();
  const video = player.locator("video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.1);
  await player.getByRole("button", { name: "Pause form animation", exact: true }).click();
  const banner = player.locator("[data-form-banner]");
  const tip = await banner.getAttribute("data-form-banner");
  await player.getByText("Playback options", { exact: true }).click();
  const position = player.getByRole("slider", { name: "Demonstration position" });
  await position.focus();
  await position.press("End");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(5.9);
  await page.waitForTimeout(1200);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await expect(banner).toHaveAttribute("data-form-banner", tip!);
  await player.getByRole("button", { name: "Resume form animation", exact: true }).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 5000 }).toBeLessThan(2);
  await expect(banner).toHaveAttribute("data-form-banner", tip!);
  // One complete replay, rather than the manual seek, advances the next tip.
  await expect(banner).toHaveAttribute("data-form-banner", String(Number(tip) + 1), { timeout: 10000 });
  await player.getByRole("button", { name: "Pause form animation", exact: true }).click();
  const pausedTime = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await page.waitForTimeout(1200);
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(pausedTime, 1);
});

test("retains a paused nonzero position through mode change and expanded preview", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await page.goto("/program");
  await page.getByRole("button", { name: "View Incline Dumbbell Curl form", exact: true }).click();
  const player = page.getByTestId("froggy-player");
  await player.scrollIntoViewIfNeeded();
  const video = player.locator("video");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.1);
  await player.getByRole("button", { name: "Pause form animation", exact: true }).click();
  const cue = await player.locator("[data-form-banner]").getAttribute("data-form-banner");
  await player.getByText("Playback options", { exact: true }).click();
  const position = player.getByRole("slider", { name: "Demonstration position" });
  await position.focus();
  await position.press("End");
  await position.press("ArrowLeft");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5.96, 2);
  await player.getByLabel("Muscle highlights").selectOption("steady");
  await expect(video).toHaveAttribute("src", /steady\.mp4$/);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5.96, 2);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await expect(player.locator("[data-form-banner]")).toHaveAttribute("data-form-banner", cue!);
  await page.getByRole("button", { name: "Expand form preview", exact: true }).click();
  const expanded = page.getByRole("dialog", { name: "Incline Dumbbell Curl · Form" });
  await expect(expanded).toBeVisible();
  await expect(expanded.locator("video")).toHaveAttribute("src", /steady\.mp4$/);
  await expect.poll(() => expanded.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5.96, 2);
  await expect.poll(() => expanded.locator("video").evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await expect(expanded.locator("[data-form-banner]")).toHaveAttribute("data-form-banner", cue!);
  await expanded.getByRole("button", { name: "Resume form animation", exact: true }).click();
  await expect(expanded.locator("[data-form-banner]")).toHaveAttribute("data-form-banner", String(Number(cue) + 1), { timeout: 10000 });
});

test("repairs a late decoder reset after expansion without playing or overriding a new scrub", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
  const login = page.getByRole("button", { name: "Dev login", exact: true });
  await waitForHydratedServerAction(login);
  await login.click();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await page.goto("/program");
  await page.getByRole("button", { name: "View Incline Dumbbell Curl form", exact: true }).click();
  const player = page.getByTestId("froggy-player");
  await player.scrollIntoViewIfNeeded();
  await expect.poll(() => player.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.1);
  await player.getByRole("button", { name: "Pause form animation", exact: true }).click();
  const cue = await player.locator("[data-form-banner]").getAttribute("data-form-banner");
  await player.getByText("Playback options", { exact: true }).click();
  await player.getByLabel("Playback speed").selectOption("0.5");
  const position = player.getByRole("slider", { name: "Demonstration position" });
  await position.press("End");
  await position.press("ArrowLeft");
  await player.getByLabel("Muscle highlights").selectOption("steady");
  await page.getByRole("button", { name: "Expand form preview", exact: true }).click();
  const expanded = page.getByRole("dialog", { name: "Incline Dumbbell Curl · Form" });
  const video = expanded.locator("video");
  const settledPosition = () => video.evaluate((v: HTMLVideoElement) => v.paused && !v.seeking ? v.currentTime : -1);
  await expect(video).toHaveAttribute("src", /steady\.mp4$/);
  await expect.poll(settledPosition).toBeCloseTo(5.96, 2);

  // A successful metadata seek can be followed by a real reset to zero.
  // Observe the actual media clock before the player can correct it.
  await video.evaluate((v: HTMLVideoElement) => {
    v.addEventListener("play", () => { v.dataset.unexpectedPlayback = "true"; });
    const observeReset = () => {
      if (v.currentTime === 0) v.dataset.decoderReset = "true";
    };
    v.addEventListener("seeking", observeReset, { once: true });
    v.addEventListener("timeupdate", observeReset, { once: true, capture: true });
    v.currentTime = 0;
    observeReset();
  });
  await expect(video).toHaveAttribute("data-decoder-reset", "true");
  await expect.poll(settledPosition).toBeCloseTo(5.96, 2);
  await expect(video).toHaveJSProperty("playbackRate", .5);
  await expect(expanded.locator("[data-form-banner]")).toHaveAttribute("data-form-banner", cue!);
  await expanded.getByText("Playback options", { exact: true }).click();
  const slider = expanded.getByRole("slider", { name: "Demonstration position" });
  await expect(slider).toHaveValue("5.96");
  await slider.press("Home");
  await expect.poll(settledPosition).toBe(0);
  await page.waitForTimeout(1200);
  expect(await settledPosition()).toBe(0);
  await expect(video).not.toHaveAttribute("data-unexpected-playback", "true");
  await expect(expanded.locator("[data-form-banner]")).toHaveAttribute("data-form-banner", cue!);
});

for (const persistent of [false, true]) {
  test(`recovers frozen playback without advancing tips${persistent ? " and bounds repeated failures" : ""}`, async ({ page }) => {
    await page.goto("/sign-in");
    await page.getByPlaceholder("allowlisted email").fill("owner@example.com");
    const login = page.getByRole("button", { name: "Dev login", exact: true });
    await waitForHydratedServerAction(login);
    await login.click();
    await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
    await page.goto("/program");
    await page.getByRole("button", { name: "View Incline Dumbbell Curl form", exact: true }).click();
    const player = page.getByTestId("froggy-player");
    await player.scrollIntoViewIfNeeded();
    const video = player.locator("video");
    const banner = player.locator("[data-form-banner]");
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.1);
    const cue = await banner.getAttribute("data-form-banner");
    // Reproduce an unpaused decoder with a frozen media clock. A normal pause /
    // play releases the one-off fault; a persistent fault also refuses reload.
    await video.evaluate((v: HTMLVideoElement, persistent) => {
      HTMLMediaElement.prototype.pause.call(v);
      Object.defineProperty(v, "paused", { configurable: true, get: () => false });
      v.play = () => Promise.resolve();
      v.pause = () => {
        v.dataset.recoveryPauses = String(Number(v.dataset.recoveryPauses ?? 0) + 1);
        if (!persistent) {
          for (const key of ["paused", "play", "pause"]) Reflect.deleteProperty(v, key);
        }
      };
      if (persistent) v.load = () => {
        v.dataset.recoveryLoads = String(Number(v.dataset.recoveryLoads ?? 0) + 1);
      };
      v.dispatchEvent(new Event("play"));
      v.dispatchEvent(new Event("waiting"));
    }, persistent);
    if (persistent) {
      await expect(player.getByRole("button", { name: "Retry video", exact: true })).toBeVisible({ timeout: 16000 });
      await expect(player.getByRole("status")).toContainText("Video stalled");
      await expect(banner).toHaveAttribute("data-form-banner", cue!);
      await expect(video).toHaveAttribute("data-recovery-loads", "1");
      const pauses = await video.getAttribute("data-recovery-pauses");
      await page.waitForTimeout(5000);
      await expect(video).toHaveAttribute("data-recovery-pauses", pauses!);
      await expect(video).toHaveAttribute("data-recovery-loads", "1");
      await video.evaluate(v => {
        for (const key of ["paused", "play", "pause", "load"]) Reflect.deleteProperty(v, key);
      });
      await player.getByRole("button", { name: "Retry video", exact: true }).click();
    } else {
      await expect(video).toHaveAttribute("data-recovery-pauses", "1", { timeout: 7000 });
      await expect(banner).toHaveAttribute("data-form-banner", cue!);
    }
    await expect(banner).toHaveAttribute("data-form-banner", String(Number(cue) + 1), { timeout: 10000 });
    await player.getByRole("button", { name: "Pause form animation", exact: true }).click();
    const time = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    const pausedCue = await banner.getAttribute("data-form-banner");
    await page.waitForTimeout(5000);
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(time, 1);
    await expect(banner).toHaveAttribute("data-form-banner", pausedCue!);
    await expect(player.getByRole("button", { name: "Retry video", exact: true })).toHaveCount(0);
  });
}
