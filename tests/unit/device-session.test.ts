import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureDeviceSession, endDeviceSession, isDeviceSessionCurrent, supersedesSession, watchDeviceSession,
  watchSignOutRetry,
} from "@/lib/device-session";

afterEach(() => { vi.unstubAllGlobals(); });

describe("sign-out recovery in a fresh public document", () => {
  function publicPage(hash: string, marker: unknown) {
    const setItem = vi.fn();
    const tab = Object.assign(new EventTarget(), {
      location: { hash },
      localStorage: { getItem: vi.fn(() => JSON.stringify(marker)), setItem },
    });
    vi.stubGlobal("window", tab);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    return tab;
  }

  it("offers only a matching closed sign-in and never opens a protected session or writes a marker", () => {
    const tab = publicPage("#10", { at: 10, closed: true });
    const update = vi.fn();
    const stop = watchSignOutRetry(10, update);
    expect(update).toHaveBeenCalledOnce();
    const current = update.mock.calls[0][0];
    expect(current()).toBe(true);
    expect(captureDeviceSession()()).toBe(false);
    expect(endDeviceSession(10)).toBe(false);
    tab.localStorage.getItem.mockReturnValue(JSON.stringify({ at: 11, closed: true }));
    expect(current()).toBe(false);
    tab.dispatchEvent(new Event("pageshow"));
    expect(update).toHaveBeenLastCalledWith(null);
    tab.localStorage.getItem.mockReturnValue(JSON.stringify({ at: 10, closed: true }));
    expect(current()).toBe(false);
    expect(tab.localStorage.setItem).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    ["#10", 11, { at: 11, closed: true }],
    ["#10", 11, { at: 10, closed: true }],
    ["#10", 10, { at: 10, closed: false }],
    ["#10", 10, { at: 11, closed: true }],
    ["#10", 10, null],
    ["#10", 10, { at: 10, closed: 1 }],
    ["#10%20", 10, { at: 10, closed: true }],
    ["", 0, { at: 0, closed: true }],
  ] as const)("rejects a stale or malformed handoff %s for %d (%#)", (hash, at, marker) => {
    const tab = publicPage(hash, marker);
    const update = vi.fn();
    watchSignOutRetry(at, update)();
    expect(update).toHaveBeenCalledExactlyOnceWith(null);
    expect(tab.localStorage.setItem).not.toHaveBeenCalled();
  });

  it("ends a legacy retry on fragment change or a newer broadcast, even if storage lags", () => {
    const tab = publicPage("#0", { at: 0, closed: true });
    let receive!: (event: MessageEvent) => void;
    vi.stubGlobal("BroadcastChannel", class {
      set onmessage(handler: (event: MessageEvent) => void) { receive = handler; }
      close() {}
    });
    const update = vi.fn();
    const stop = watchSignOutRetry(0, update);
    const current = update.mock.calls[0][0];
    expect(current()).toBe(true);
    receive(new MessageEvent("message", { data: { at: 11, closed: false } }));
    expect(current()).toBe(false);
    stop();
    update.mockClear();
    const stopAgain = watchSignOutRetry(0, update);
    tab.location.hash = "";
    tab.dispatchEvent(new Event("hashchange"));
    expect(update).toHaveBeenLastCalledWith(null);
    stopAgain();
  });
});

describe("protected tabs", () => {
  it("lets only the initiating tab retry while a slow sign-out keeps all device actions closed", () => {
    const data = new Map<string, string>();
    const tab = new EventTarget();
    vi.stubGlobal("window", Object.assign(tab, { localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    } }));
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    const stop = watchDeviceSession(10, vi.fn());
    const queued = captureDeviceSession();
    const check = endDeviceSession(10);
    if (!check) throw new Error("Expected a sign-out attempt");
    tab.dispatchEvent(new Event("focus"));
    expect(check()).toBe(true);
    expect(queued()).toBe(false);
    expect(captureDeviceSession()()).toBe(false);
    expect(endDeviceSession(10)).toBe(false);
    expect(JSON.parse(data.get("repbook:device-session:v1")!)).toEqual({ at: 10, closed: true });
    // A new login supersedes a slow response even before a storage event.
    data.set("repbook:device-session:v1", JSON.stringify({ at: 11, closed: false }));
    expect(check()).toBe(false);
    stop();
  });

  it("revokes retries on broadcast-only sign-in and on remount of the same timestamp", () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", new EventTarget());
    let receive!: (event: MessageEvent) => void;
    vi.stubGlobal("BroadcastChannel", class {
      set onmessage(handler: (event: MessageEvent) => void) { receive = handler; }
      postMessage() {}
      close() {}
    });
    const stop = watchDeviceSession(10, vi.fn());
    const check = endDeviceSession(10);
    if (!check) throw new Error("Expected a sign-out attempt");
    receive(new MessageEvent("message", { data: { at: 10, closed: true } }));
    expect(check()).toBe(true);
    receive(new MessageEvent("message", { data: { at: 11, closed: false } }));
    expect(check()).toBe(false);
    stop();
    const stopNew = watchDeviceSession(11, vi.fn());
    const newCheck = endDeviceSession(11);
    if (!newCheck) throw new Error("Expected a sign-out attempt");
    stopNew();
    const stopAgain = watchDeviceSession(11, vi.fn());
    expect(newCheck()).toBe(false);
    stopAgain();
  });

  it("revokes pending work on broadcast alone and never revives it on remount", () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", new EventTarget());
    let receive!: (event: MessageEvent) => void;
    vi.stubGlobal("BroadcastChannel", class {
      set onmessage(handler: (event: MessageEvent) => void) { receive = handler; }
      postMessage() {}
      close() {}
    });
    const invalidate = vi.fn();
    const stop = watchDeviceSession(10, invalidate);
    const check = captureDeviceSession();
    expect(check()).toBe(true);
    receive(new MessageEvent("message", { data: { at: 10, closed: true } }));
    expect(invalidate).toHaveBeenCalledOnce();
    expect(check()).toBe(false);
    stop();
    const stopNew = watchDeviceSession(11, vi.fn());
    expect(captureDeviceSession()()).toBe(true);
    expect(check()).toBe(false);
    stopNew();
  });

  it("refuses a delayed sign-out rather than redirecting the next signed-in account", () => {
    const tab = new EventTarget();
    let raw = JSON.stringify({ at: 10, closed: false });
    const setItem = vi.fn();
    vi.stubGlobal("window", Object.assign(tab, { localStorage: { getItem: () => raw, setItem } }));
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    const stop = watchDeviceSession(10, vi.fn());
    raw = JSON.stringify({ at: 11, closed: false });
    expect(endDeviceSession(10)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    stop();
  });

  it("ignores older signals, an open matching sign-in and malformed markers", () => {
    for (const value of [undefined, false, { at: 1, closed: true }, { at: 2, closed: false },
      { at: 3 }, { at: "3", closed: true }, { at: Infinity, closed: true }]) {
      expect(supersedesSession(value, 2)).toBe(false);
    }
    expect(supersedesSession({ at: 2, closed: true }, 2)).toBe(true);
    expect(supersedesSession({ at: 3, closed: false }, 2)).toBe(true);
  });

  it("detects missed sign-out on restore without letting delayed tabs reopen a closed sign-in", () => {
    const tab = new EventTarget();
    const data = new Map<string, string>();
    vi.stubGlobal("window", Object.assign(tab, { localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    } }));
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("BroadcastChannel", undefined);
    const invalidate = vi.fn();
    const stop = watchDeviceSession(10, invalidate);
    expect(isDeviceSessionCurrent(10)).toBe(true);
    endDeviceSession(10);
    expect(isDeviceSessionCurrent(10)).toBe(false);
    tab.dispatchEvent(new Event("pageshow"));
    expect(invalidate).toHaveBeenCalledOnce();
    stop();
    const old = vi.fn();
    watchDeviceSession(10, old)();
    expect(old).toHaveBeenCalledOnce();
    const next = vi.fn();
    const stopNext = watchDeviceSession(11, next);
    endDeviceSession(10);
    tab.dispatchEvent(new Event("focus"));
    expect(isDeviceSessionCurrent(11)).toBe(true);
    expect(next).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledOnce();
    stopNext();
  });
});
