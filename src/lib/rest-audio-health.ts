import { cancelRestTonePatterns, resumeRestAudioContext } from "@/lib/rest-alert-preference";

const samples = new WeakMap<AudioContext, { audioTime: number; sampledAt: number }>();
const unhealthy = new WeakSet<AudioContext>();
const checks = new WeakMap<AudioContext, Promise<boolean>>();

async function clockAdvances(context: AudioContext, expired: () => boolean) {
  // A real resume can report running several hundred milliseconds before
  // rendering starts. Return on the first advance instead of sleeping for the
  // full startup allowance or repeatedly restarting a slow output device.
  const before = context.currentTime;
  const pollMs = 50;
  const startupMs = 600;
  for (let elapsed = 0; elapsed < startupMs; elapsed += pollMs) {
    await new Promise<void>(resolve => setTimeout(resolve, pollMs));
    if (expired() || context.state !== "running") return false;
    if (context.currentTime > before) return true;
  }
  return false;
}

/** A clock that moved before the page went to sleep can still be frozen on
 * return. Verify a fresh interval after resume and before spending the one
 * completion cue. Ordinary countdown ticks can use the prior sample.
 */
export async function ensureRestAudioProgress(
  context: AudioContext | null,
  { verifyProgress = false } = {},
) {
  if (!context || context.state === "closed") return false;
  const pending = checks.get(context);
  if (pending) return pending;
  const now = performance.now();
  const sample = samples.get(context);
  const interrupted = context.state !== "running";
  const unchanged = sample && context.currentTime === sample.audioTime;
  const stalled = unchanged && now - sample.sampledAt >= 750;
  if (!interrupted && !verifyProgress && !stalled) {
    if (unchanged) return !unhealthy.has(context);
    unhealthy.delete(context);
    samples.set(context, { audioTime: context.currentTime, sampledAt: now });
    return true;
  }

  let expired = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const check = Promise.race([
    (async () => {
      if (interrupted) {
        cancelRestTonePatterns(context);
        if (!await resumeRestAudioContext(context) || expired) return false;
      }
      if (interrupted || verifyProgress || !stalled) {
        if (await clockAdvances(context, () => expired)) return true;
        if (expired || context.state === "closed") return false;
      }
      // Keep the retry and the clock checks inside one shared time budget.
      cancelRestTonePatterns(context);
      await context.suspend();
      if (expired) return false;
      const resumed = await resumeRestAudioContext(context);
      if (!resumed || expired) return false;
      return clockAdvances(context, () => expired);
    })(),
    new Promise<boolean>(resolve => {
      timeout = setTimeout(() => { expired = true; resolve(false); }, 1500);
    }),
  ]).catch(() => false).then(advancing => {
    expired = true;
    clearTimeout(timeout);
    if (advancing) unhealthy.delete(context);
    else unhealthy.add(context);
    samples.set(context, { audioTime: context.currentTime, sampledAt: performance.now() });
    checks.delete(context);
    return advancing;
  });
  checks.set(context, check);
  return check;
}
