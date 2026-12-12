import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { parseProgramScheduleDocument } from "@/lib/program-schedule";
import {
  changeRotation, reviewRepeatedSchedule, reviewSimpleDraft, simpleDraft, visibleDayCount,
} from "@/components/program/program-schedule-draft";
import { ScheduleSummary } from "@/components/program/program-schedule-editor";
import Page from "@/app/(main)/program/schedule/page";

const mocks = vi.hoisted(() => ({ current: vi.fn(), program: vi.fn(), publish: vi.fn() }));
vi.mock("@/lib/user", () => ({
  getCurrentUser: async () => ({ id: "owner", profile: { timezone: "America/Toronto" } }),
}));
vi.mock("@/db", () => ({ getDb: async () => ({}) }));
vi.mock("@/services/program-presentation", () => ({ getActiveProgramPresentation: mocks.program }));
vi.mock("@/services/program-schedules", () => ({ getProgramScheduleEditorState: mocks.current }));
vi.mock("@/app/actions/program-schedules", () => ({ publishProgramScheduleAction: mocks.publish }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const routines = [{ name: "Upper body", lineageId: crypto.randomUUID() }];
const rotation = parseProgramScheduleDocument({
  schemaVersion: "program-schedule/1",
  startsOn: "2028-02-25",
  targetEndsOn: "2028-03-09",
  phases: [{
    id: crypto.randomUUID(), name: "Build", order: 1, notes: "First line\nSecond line",
    boundary: { kind: "program_week_range", startWeek: 1, endWeek: 2 },
    schedule: {
      kind: "rolling", lengthDays: 10,
      days: Array.from({ length: 10 }, (_, index) => ({
        position: index + 1,
        event: {
          id: crypto.randomUUID(),
          ...(index === 9
            ? { kind: "resistance", routineLineageId: routines[0].lineageId }
            : index === 8
              ? {
                  kind: "cardio", modality: "Row", intensity: "Easy",
                  durationMinutes: { min: 20, max: 30 }, notes: "Start gently.\nStay relaxed.",
                }
              : { kind: "rest" }),
        },
      })),
    },
  }],
});
const original = simpleDraft(rotation)!;
const advanced = parseProgramScheduleDocument({
  ...rotation,
  targetEndsOn: "2028-03-11",
  phases: [
    rotation.phases[0],
    {
      id: crypto.randomUUID(), name: "Reset", order: 2, notes: "Review afterwards.",
      boundary: { kind: "local_date_range", startsOn: "2028-03-10", endsOn: "2028-03-11" },
      schedule: { kind: "rolling", lengthDays: 1, days: [
        { position: 1, event: { id: crypto.randomUUID(), kind: "recovery" } },
      ] },
    },
  ],
});

describe("schedule editor", () => {
  it("keeps slot identities, notes, dates and cardio through clearing and retyping a rotation", () => {
    const blank = changeRotation(original, "rolling", "");
    expect(visibleDayCount(blank)).toBeNull();
    expect(reviewSimpleDraft(blank, routines).document).toBeUndefined();
    const firstDigit = changeRotation(blank, "rolling", "1");
    const restored = changeRotation(firstDigit, "rolling", "10");
    expect(restored.slots).toEqual(original.slots);
    expect(reviewSimpleDraft(restored, routines)).toEqual({ document: rotation, omitted: [] });
  });

  it("lists parked days explicitly and restores them after changing schedule types", () => {
    const fixed = changeRotation(original, "fixed_7_day");
    const preview = reviewSimpleDraft(fixed, routines);
    expect(preview.document?.phases[0].schedule.days).toHaveLength(7);
    expect(preview.omitted).toEqual(original.slots.slice(7));
    const shorter = changeRotation(fixed, "rolling", "4");
    expect(reviewSimpleDraft(shorter, routines).omitted).toEqual(original.slots.slice(4));
    const longer = changeRotation(shorter, "rolling", "14");
    expect(longer.slots.slice(0, 10)).toEqual(original.slots);
    expect(new Set(longer.slots.map(({ id }) => id)).size).toBe(14);
    expect(reviewSimpleDraft(changeRotation(fixed, "rolling"), routines).document).toEqual(rotation);
  });

  it("retains an explicit end date when the start or duration changes without inventing one", () => {
    const next = { ...original, startsOn: "2028-03-10", durationWeeks: "1" };
    const review = reviewSimpleDraft(next, routines);
    expect(review.document?.targetEndsOn).toBe("2028-03-16");
    expect(reviewSimpleDraft({ ...next, explicitTargetEnd: false }, routines).document)
      .not.toHaveProperty("targetEndsOn");
    const markup = renderToStaticMarkup(<ScheduleSummary document={review.document!} routines={routines} />);
    expect(markup).toContain("No date in this phase");
    expect(markup).toContain("Upper body");
  });

  it("does not round invalid numbers, substitute a missing routine or silently flatten mixed phases", () => {
    for (const rotationDays of ["", "0", "15", "2.5", "1e1"]) {
      expect(reviewSimpleDraft({ ...original, rotationDays }, routines).document).toBeUndefined();
    }
    expect(reviewSimpleDraft({ ...original, durationWeeks: "2.5" }, routines).document).toBeUndefined();
    expect(reviewSimpleDraft({ ...original, startsOn: "2027-02-29" }, routines).document).toBeUndefined();
    expect(reviewSimpleDraft({
      ...original, cardio: { ...original.cardio, minMinutes: "31" },
    }, routines).document).toBeUndefined();
    expect(reviewSimpleDraft(original, []).error).toContain("unavailable");
    expect(simpleDraft(advanced)).toBeNull();
    expect(reviewRepeatedSchedule(advanced, "2028-03-12", []).document).toBeUndefined();
  });

  it("moves date phases by local days across leap day and daylight saving, preserving intent IDs and notes", () => {
    const reviewed = reviewRepeatedSchedule(advanced, "2028-03-09", routines);
    expect(reviewed.document).toEqual({
      ...advanced,
      startsOn: "2028-03-09", targetEndsOn: "2028-03-24",
      phases: [advanced.phases[0], {
        ...advanced.phases[1],
        boundary: { kind: "local_date_range", startsOn: "2028-03-23", endsOn: "2028-03-24" },
      }],
    });
    expect(advanced.targetEndsOn).toBe("2028-03-11");
    const markup = renderToStaticMarkup(<ScheduleSummary document={reviewed.document!} routines={routines} />);
    expect(markup).toContain("Review afterwards.");
    expect(markup).toContain("Row · 20–30 min · Easy");
    expect(markup).toContain("Stay relaxed.");
    expect(markup).toContain('dateTime="2028-03-23"');
    expect(markup).toContain('dateTime="2028-03-24"');
    expect(markup).toContain("Thu, Mar 23");
  });

  async function renderPage(state: Record<string, unknown>) {
    mocks.program.mockResolvedValue({
      program: { id: "program", name: "Four days" }, version: { id: "current" }, days: routines,
    });
    mocks.current.mockResolvedValue({
      version: { id: "schedule", document: rotation },
      intact: true, inUse: true, canStartNextCycle: false, nextEvent: null,
      expectedOwnerRevision: "125", earliestNextStartDate: null,
      ...state,
    });
    return renderToStaticMarkup(await Page());
  }

  it("blocks editing and repeat when a scheduled day is missing", async () => {
    const markup = await renderPage({ intact: false, canStartNextCycle: true, earliestNextStartDate: "2028-03-12" });
    expect(markup).toContain("Schedule unavailable");
    expect(markup).not.toContain("Review next cycle");
    expect(markup).not.toContain("Replace unused schedule");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("does not mistake no upcoming day for permission to start a cycle", async () => {
    const markup = await renderPage({ hasStartedEvent: true });
    expect(markup).toContain("Finish the workout you started");
    expect(markup).not.toContain("Review next cycle");
    expect((await renderPage({}))).not.toContain("Review next cycle");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("offers review without publishing a completed cycle automatically", async () => {
    const complete = { canStartNextCycle: true, earliestNextStartDate: "2028-03-12" };
    const markup = await renderPage(complete);
    expect(markup).toContain("Plan your next cycle");
    expect(markup).toContain("Review next cycle");
    expect(markup).toContain('min="2028-03-12"');
    expect(markup).toContain('value="2028-03-12"');
    expect(markup).toContain("First line");
    expect(markup).not.toContain("Replace unused schedule");
    const repeat = await renderPage({ ...complete, version: { id: "schedule", document: advanced } });
    expect(repeat).toContain("Repeat your saved phases");
    expect(repeat).toContain("Review afterwards.");
    expect(repeat).not.toContain("Length in weeks");
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.current).toHaveBeenLastCalledWith({}, "owner", "program", "America/Toronto");
  });

  it("shows the replacement cutoff for a future cycle after earlier attendance", async () => {
    const markup = await renderPage({
      inUse: false, nextEvent: {}, earliestReplacementDate: "2028-02-27",
    });
    expect(markup).toContain('min="2028-02-27"');
    expect(markup).toContain("Choose a start date on or after 2028-02-27.");
    expect(markup).not.toContain("Review next cycle");
  });
});
