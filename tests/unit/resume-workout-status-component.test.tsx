import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  readSessionDeviceWork,
  ResumeWorkoutStatus,
} from "@/components/dashboard/resume-workout-status";
import {
  NO_SESSION_DEVICE_WORK,
  sessionDeviceWorkIsClear,
} from "@/lib/resume-device-work";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const OWNER = "20000000-0000-4000-8000-000000000001";
const SESSION = "30000000-0000-4000-8000-000000000001";
const EMPTY_SETS = { entries: [], quarantined: [], error: null };
const EMPTY_CHANGES = { entries: [], error: null };

describe("ResumeWorkoutStatus", () => {
  it("claims nothing about saving or the next step before this device is read", () => {
    const html = renderToStaticMarkup(
      <ResumeWorkoutStatus
        positionVersion="server-render-1"
        ownerId={OWNER}
        sessionId={SESSION}
        upNext={{ title: "Barbell Back Squat · set 2", detail: "6–8 reps · 95 lb" }}
      />,
    );
    expect(html).toBe("");
  });
});

describe("readSessionDeviceWork", () => {
  it("reads two empty, readable queues as clear", () => {
    const work = readSessionDeviceWork(OWNER, SESSION, {
      getItem: () => null,
      storageAvailable: () => true,
      sets: () => EMPTY_SETS,
      changes: () => EMPTY_CHANGES,
    });
    expect(work).toEqual(NO_SESSION_DEVICE_WORK);
    expect(sessionDeviceWorkIsClear(work)).toBe(true);
  });

  it.each(["v1", "v2"])("withholds Up next for a scoped %s finish copy without exposing its contents", (version) => {
    const key = `workout-tracker:finish-recovery:${version}:${OWNER}:${SESSION}`;
    const readers = {
      storageAvailable: () => true,
      getItem: (name: string) => name === key ? "private synthetic note" : null,
      sets: () => EMPTY_SETS,
      changes: () => EMPTY_CHANGES,
    };
    const work = readSessionDeviceWork(OWNER, SESSION, readers);
    expect(work.hasFinishCopy).toBe(true);
    expect(sessionDeviceWorkIsClear(work)).toBe(false);
    expect(JSON.stringify(work)).not.toContain("private synthetic note");
    expect(readSessionDeviceWork(SESSION, SESSION, readers)).toEqual(NO_SESSION_DEVICE_WORK);
    expect(readSessionDeviceWork(OWNER, OWNER, readers)).toEqual(NO_SESSION_DEVICE_WORK);
    expect(readSessionDeviceWork(OWNER, SESSION, {
      ...readers, getItem: () => { throw new Error("refused"); },
    }).storageUnavailable).toBe(true);
  });

  it("does not mistake refused storage for empty queues", () => {
    const work = readSessionDeviceWork(OWNER, SESSION, {
      getItem: () => null,
      storageAvailable: () => false,
      sets: () => EMPTY_SETS,
      changes: () => EMPTY_CHANGES,
    });
    expect(work.storageUnavailable).toBe(true);
    expect(sessionDeviceWorkIsClear(work)).toBe(false);
  });

  it("fails closed when a queue reader throws", () => {
    const work = readSessionDeviceWork(OWNER, SESSION, {
      getItem: () => null,
      storageAvailable: () => true,
      sets: () => {
        throw new Error("synthetic storage failure");
      },
      changes: () => EMPTY_CHANGES,
    });
    expect(sessionDeviceWorkIsClear(work)).toBe(false);
  });
});
