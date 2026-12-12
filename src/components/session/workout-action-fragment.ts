// A workout may advance faster than the browser accepts History API updates.
// Only the URL follows this clock. Rendering, scrolling and focus never wait.
const MIN_INTERVAL_MS = 200;
const RETRY_DELAY_MS = 1_000;

export function createWorkoutActionFragment() {
  let nextWriteAt = 0;
  let timer: number | undefined;

  function cancel() {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  }

  function follow(
    targetId: string,
    isCurrent: () => boolean,
    onMatch: () => void,
  ) {
    cancel();
    const original = window.location.href;
    const destination = new URL(original);
    destination.hash = targetId;

    function update(canRetry: boolean) {
      timer = undefined;
      if (window.location.href !== original || !isCurrent()) return;
      if (original === destination.href) {
        onMatch();
        return;
      }
      const wait = nextWriteAt - performance.now();
      if (wait > 0) {
        timer = window.setTimeout(() => update(canRetry), Math.ceil(wait));
        return;
      }
      try {
        window.history.replaceState(window.history.state, "", destination.href);
      } catch (error) {
        // A browser may still refuse an update after other navigation. Retry
        // once while this remains the active action. Never navigate by hash.
        if (!(error instanceof DOMException && error.name === "SecurityError")) {
          throw error;
        }
        nextWriteAt = performance.now() + RETRY_DELAY_MS;
        if (canRetry) {
          timer = window.setTimeout(() => update(false), RETRY_DELAY_MS);
        }
        return;
      }
      nextWriteAt = performance.now() + MIN_INTERVAL_MS;
      if (window.location.href === destination.href) onMatch();
    }

    update(true);
  }

  return { follow, cancel };
}
