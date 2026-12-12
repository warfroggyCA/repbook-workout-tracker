// A cross-tab invalidation hint only. Authentication remains server-side.
// Store no identity, credential, note or workout. A signed-out tab must not
// revive its controls when a delayed storage or pageshow event arrives.
const revisionKey = "repbook:device-session:v1";
type Revision = { at: number; closed: boolean };

// Only the protected layout registers a session. Capture its lifetime before
// awaiting a browser lock, including when a broadcast is the only signal.
let mounted: Revision | undefined;

export function captureDeviceSession() {
  const origin = mounted;
  return () => !!origin && mounted === origin && isDeviceSessionCurrent(origin.at);
}

export const changedDeviceSession = {
  ok: false,
  reason: "Your sign-in changed. Sign in again to review this device copy.",
} as const;

export function supersedesSession(value: unknown, signedInAt: number): value is Revision {
  if (typeof value !== "object" || !value) return false;
  const next = value as Partial<Revision>;
  return typeof next.at === "number" && Number.isSafeInteger(next.at) && next.at >= 0 &&
    typeof next.closed === "boolean" &&
    (next.at > signedInAt || (next.at === signedInAt && next.closed));
}

function readRevision(): unknown {
  try { return JSON.parse(window.localStorage.getItem(revisionKey) ?? "null"); }
  catch { return null; }
}

function signal(revision: Revision) {
  try { window.localStorage.setItem(revisionKey, JSON.stringify(revision)); }
  catch { /* Also notify open tabs when storage is unavailable. */ }
  try {
    const channel = new BroadcastChannel(revisionKey);
    channel.postMessage(revision);
    channel.close();
  } catch { /* Storage events cover browsers without BroadcastChannel. */ }
}

export function endDeviceSession(at: number) {
  if (!mounted || !isDeviceSessionCurrent(at)) return false;
  const origin = mounted;
  origin.closed = true;
  signal({ at, closed: true });
  // Only the initiating boundary may retry the sign-out. This cannot
  // re-enable device operations or follow a new sign-in or remount.
  return () => {
    const prior = readRevision();
    return mounted === origin && (!supersedesSession(prior, at) || prior.at === at);
  };
}

function observeDeviceRevisions(observe: (revision: unknown) => void) {
  let channel: BroadcastChannel | undefined;
  const check = () => observe(readRevision());
  const storage = (event: StorageEvent) => {
    if (event.key === revisionKey || event.key === null) check();
  };
  try {
    channel = new BroadcastChannel(revisionKey);
    channel.onmessage = (event) => observe(event.data);
  } catch { /* Also observe storage and restored documents. */ }
  window.addEventListener("storage", storage);
  window.addEventListener("pageshow", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return () => {
    channel?.close();
    window.removeEventListener("storage", storage);
    window.removeEventListener("pageshow", check);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", check);
  };
}

export function watchDeviceSession(at: number, invalidate: () => void) {
  const session = { at, closed: false };
  mounted = session;
  const observe = (revision: unknown) => {
    if (!supersedesSession(revision, at)) return;
    session.closed = true;
    if (revision.at > at && mounted === session) mounted = undefined;
    invalidate();
  };
  const stop = observeDeviceRevisions(observe);
  const prior = readRevision();
  if (supersedesSession(prior, at)) observe(prior);
  else if (!prior || (prior as Partial<Revision>).at !== at) signal({ at, closed: false });
  return () => {
    if (mounted === session) mounted = undefined;
    stop();
  };
}

// A hung Server Action blocks subsequent actions in this document. The public
// sign-in page can offer an explicit retry in a new document without ever
// registering a protected session or writing a marker. The fragment is not
// sent to the server. The server checks the real sign-in again on submit.
export function watchSignOutRetry(at: number, update: (check: (() => boolean) | null) => void) {
  let active = true;
  const matches = () => {
    const prior = readRevision();
    return active && Number.isSafeInteger(at) && at >= 0 && window.location.hash === `#${at}` &&
      supersedesSession(prior, at) && prior.at === at && prior.closed;
  };
  const observe = (revision: unknown) => {
    if (!active) return;
    if (!matches() || (supersedesSession(revision, at) && revision.at > at)) {
      active = false;
      update(null);
    }
  };
  const stop = observeDeviceRevisions(observe);
  window.addEventListener("hashchange", observe);
  observe(null);
  if (active) update(matches);
  return () => {
    active = false;
    stop();
    window.removeEventListener("hashchange", observe);
  };
}

export function isDeviceSessionCurrent(at: number) {
  return mounted?.at === at && !mounted.closed && !supersedesSession(readRevision(), at);
}
