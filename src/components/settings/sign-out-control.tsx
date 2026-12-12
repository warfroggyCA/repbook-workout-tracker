"use client";

import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useDeviceSignOut } from "@/components/device-session-boundary";
import { captureDeviceSession } from "@/lib/device-session";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  describeSignOutDeviceStore,
  discardSignOutDeviceWork,
  getSignOutDeviceWorkServerSnapshot,
  getSignOutDeviceWorkSnapshot,
  subscribeToSignOutDeviceWork,
  type SignOutDeviceWorkSnapshot,
} from "@/lib/sign-out-device-work";

export function SignOutControl({ ownerId }: { ownerId: string }) {
  const finishSignOut = useDeviceSignOut();
  const popup = useRef<HTMLDivElement>(null);
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      subscribeToSignOutDeviceWork(ownerId, onStoreChange),
    [ownerId],
  );
  const getSnapshot = useCallback(
    () => getSignOutDeviceWorkSnapshot(ownerId),
    [ownerId],
  );
  const getServerSnapshot = useCallback(
    () => getSignOutDeviceWorkServerSnapshot(ownerId),
    [ownerId],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  );
  const [open, setOpen] = useState(false);
  const [reviewed, setReviewed] = useState<SignOutDeviceWorkSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const listedStores = snapshot.stores.filter(
    (store) => store.ownerEntryCount > 0 || store.quarantinedCount > 0 || store.error != null,
  );

  function beginSignOut() {
    setError(null);
    const latest = getSignOutDeviceWorkSnapshot(ownerId);
    if (latest.needsReview) {
      setReviewed(latest);
      setOpen(true);
      return;
    }
    finishSignOut();
  }

  function keepCopiesAndSignOut() {
    if (isDiscarding) return;
    setError(null);
    const latest = getSignOutDeviceWorkSnapshot(ownerId);
    if (latest.finishDetails !== reviewed?.finishDetails) {
      setReviewed(latest);
      setError("Finish details changed. Review this message before signing out.");
      return;
    }
    finishSignOut();
  }

  async function discardAndSignOut() {
    if (isDiscarding || !reviewed) return;
    setError(null);
    setIsDiscarding(true);
    const stillCurrent = captureDeviceSession();
    const result = await discardSignOutDeviceWork(ownerId, reviewed);
    if (!stillCurrent()) return;
    if (!result.ok) {
      setReviewed(getSignOutDeviceWorkSnapshot(ownerId));
      setError(result.reason);
      setIsDiscarding(false);
      return;
    }
    finishSignOut();
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={isDiscarding}
        onClick={beginSignOut}
      >
        {isDiscarding ? "Signing out…" : "Sign out"}
      </Button>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (isDiscarding && !nextOpen) return;
          setOpen(nextOpen);
        }}
      >
        <DialogContent
          ref={popup}
          tabIndex={-1}
          initialFocus={popup}
          showCloseButton={false}
          className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere]"
        >
          <DialogHeader>
            <DialogTitle className="leading-tight">Before you sign out</DialogTitle>
            <DialogDescription>
              {snapshot.finishDetails === "retained"
                ? "Finish details stay on this device. Resume the workout from Today or check the saved workout in History."
                : snapshot.finishDetails === "unknown"
                  ? "We couldn’t check for Finish details. Signing out keeps any copies on this device."
                  : "Review the copies saved on this device for your account."}
            </DialogDescription>
          </DialogHeader>
          {listedStores.length > 0 && (
            <div className="space-y-2">
              {snapshot.canDiscardOwnerCopies && (
                <p className="font-medium">Only the listed copies can be discarded.</p>
              )}
              <ul
                aria-label="Saved device work"
                className="space-y-1 text-sm text-muted-foreground"
              >
                {listedStores.map((store) => (
                  <li key={store.kind}>{describeSignOutDeviceStore(store)}</li>
                ))}
              </ul>
            </div>
          )}
          {(snapshot.quarantinedCount > 0 || snapshot.errorCount > 0) && (
            <p className="text-sm text-muted-foreground">
              Unreadable or unattributable copies cannot be safely discarded in
              bulk. Keep them and review them after signing in again.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="flex-col sm:flex-col">
            <DialogClose
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="touch"
                  disabled={isDiscarding}
                />
              }
            >
              Stay signed in
            </DialogClose>
            <Button
              type="button"
              size="touch"
              disabled={isDiscarding}
              onClick={keepCopiesAndSignOut}
            >
              Sign out and keep copies
            </Button>
            {snapshot.canDiscardOwnerCopies && (
              <Button
                type="button"
                variant="destructive"
                size="touch"
                disabled={isDiscarding}
                onClick={discardAndSignOut}
              >
                {isDiscarding
                  ? "Discarding copies…"
                  : "Discard listed copies and sign out"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
