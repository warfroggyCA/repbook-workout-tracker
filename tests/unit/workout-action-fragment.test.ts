import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkoutActionFragment } from "@/components/session/workout-action-fragment";

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const location = new URL("http://127.0.0.1/session/demo?view=current");
  const state = { route: "session" };
  const replaceState = vi.fn((_state: unknown, _title: string, url: string) => {
    location.href = url;
  });
  vi.stubGlobal("window", {
    location, history: { state, replaceState }, setTimeout, clearTimeout,
  });
  const writer = createWorkoutActionFragment();
  const matched = vi.fn<(target: string) => void>();
  const follow = (target: string, isCurrent = () => true) => {
    writer.follow(target, isCurrent, () => matched(target));
  };
  return { location, state, replaceState, follow, matched, cancel: writer.cancel };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("automatic workout fragments", () => {
  it("updates ordinary sets immediately and preserves route, search and state", () => {
    const { follow, location, replaceState, state, matched } = setup();
    follow("set-entry-one");
    expect(location.hash).toBe("#set-entry-one");
    expect(replaceState.mock.calls[0][0]).toBe(state);
    vi.advanceTimersByTime(300);
    follow("workout-rest-status");
    expect(location.href).toBe("http://127.0.0.1/session/demo?view=current#workout-rest-status");
    expect(matched).toHaveBeenCalledTimes(2);
  });

  it("bounds rapid updates and catches up to the last set without replaying earlier ones", () => {
    const { follow, location, replaceState, matched } = setup();
    for (let n = 1; n <= 200; n++) {
      follow(`set-entry-${n}`);
      vi.advanceTimersByTime(40);
    }
    vi.runAllTimers();
    expect(replaceState.mock.calls.length).toBeLessThanOrEqual(42);
    expect(location.hash).toBe("#set-entry-200");
    expect(matched).toHaveBeenLastCalledWith("set-entry-200");
    expect(matched.mock.calls).toHaveLength(replaceState.mock.calls.length);
  });

  it("cancels the trailing action even on returning to an already matching link", () => {
    const { follow, location, replaceState, matched } = setup();
    follow("first");
    follow("second");
    expect(matched).not.toHaveBeenCalledWith("second");
    follow("first");
    vi.runAllTimers();
    expect(location.hash).toBe("#first");
    expect(replaceState).toHaveBeenCalledTimes(1);
  });

  it.each(["/today", "?view=all", "#retained-set-copy"])(
    "does not overwrite a navigation to %s",
    (next) => {
      const { follow, location, replaceState } = setup();
      follow("first");
      follow("second");
      location.href = new URL(next, location).href;
      vi.runAllTimers();
      expect(replaceState).toHaveBeenCalledTimes(1);
    },
  );

  it("drops stale actions and cancels on dismissal or an explicit choice", () => {
    const { follow, cancel, location } = setup();
    follow("first");
    let active = true;
    follow("second", () => active);
    active = false;
    vi.advanceTimersByTime(200);
    expect(location.hash).toBe("#first");
    follow("third");
    follow("finish-workout");
    cancel();
    vi.runAllTimers();
    expect(location.hash).toBe("#third");
  });

  it("recovers from a refusal without marking a missing fragment as consumed", () => {
    const { follow, matched, location, replaceState } = setup();
    replaceState.mockImplementationOnce(() => { throw new DOMException("", "SecurityError"); });
    follow("first");
    expect(matched).not.toHaveBeenCalled();
    expect(location.hash).toBe("");
    vi.runAllTimers();
    expect(matched).toHaveBeenCalledExactlyOnceWith("first");
    expect(location.hash).toBe("#first");
  });

  it("only retries the newest eligible target if the browser remains unavailable", () => {
    const { follow, matched, replaceState } = setup();
    replaceState.mockImplementation(() => { throw new DOMException("", "SecurityError"); });
    follow("first");
    follow("second");
    vi.runAllTimers();
    expect(replaceState.mock.calls.map(([, , url]) => new URL(url).hash))
      .toEqual(["#first", "#second", "#second"]);
    expect(matched).not.toHaveBeenCalled();
  });

  it("does not hide unrelated programming errors", () => {
    const { follow, replaceState } = setup();
    replaceState.mockImplementationOnce(() => { throw new DOMException("", "DataCloneError"); });
    expect(() => follow("first")).toThrow(DOMException);
  });
});
