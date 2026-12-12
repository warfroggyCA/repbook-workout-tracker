"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { signOutCurrentUser } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { endDeviceSession, watchDeviceSession, watchSignOutRetry } from "@/lib/device-session";
import { isDocumentActionTimeout, reportDeploymentMismatch, withDocumentActionDeadline } from "@/lib/deployment-recovery";

const DeviceSignOut = createContext<() => void>(() => {});

export function useDeviceSignOut() {
  return useContext(DeviceSignOut);
}

export function DeviceSessionBoundary({ signedInAt, children, retryOnly = false }: {
  signedInAt: number;
  children?: ReactNode;
  retryOnly?: boolean;
}) {
  const [view, setView] = useState<"open" | "checking" | "pending" | "retry" | "reload" | "changed">(
    retryOnly ? "checking" : "open",
  );
  const canFinish = useRef<(() => boolean) | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    if (retryOnly) return watchSignOutRetry(signedInAt, (check) => {
      canFinish.current = check;
      setView(check ? "retry" : "changed");
    });
    return watchDeviceSession(signedInAt, () => {
      // Our own broadcast must not replace a pending attempt or its retry.
      if (!canFinish.current?.()) setView("changed");
    });
  }, [signedInAt, retryOnly]);

  async function submitSignOut() {
    if (pending.current) return;
    const current = canFinish.current;
    if (!current?.()) {
      setView("changed");
      return;
    }
    pending.current = true;
    setView("pending");
    try {
      const result = await withDocumentActionDeadline(signOutCurrentUser(signedInAt));
      if (!current() || result?.status === "changed") setView("changed");
      else if (result?.status === "signed_out" || result?.status === "no_session") {
        window.location.replace("/sign-in");
      } else setView("retry");
    } catch (error) {
      if (!current()) setView("changed");
      else if (isDocumentActionTimeout(error) || reportDeploymentMismatch(error)) setView("reload");
      else setView("retry");
    } finally {
      pending.current = false;
    }
  }

  function beginSignOut() {
    const check = endDeviceSession(signedInAt);
    if (!check) {
      if (!canFinish.current?.()) setView("changed");
      return;
    }
    canFinish.current = check;
    void submitSignOut();
  }

  if (view === "open") return <DeviceSignOut.Provider value={beginSignOut}>{children}</DeviceSignOut.Provider>;
  if (view === "pending" || view === "checking") return (
    <main className="mx-auto max-w-sm space-y-4 p-6">
      <p role="status">{view === "pending" ? "Signing out…" : "Checking sign-out…"}</p>
    </main>
  );
  if (view === "retry" || view === "reload") return (
    <main className="mx-auto max-w-sm space-y-4 p-6">
      <h1 className="text-lg font-semibold">Sign-out not confirmed</h1>
      {view === "reload" ? <>
        <p role="alert">Your information is hidden. Open a fresh page to check your sign-in before trying again.</p>
        {retryOnly ? (
          <Button type="button" onClick={() => window.location.reload()}>Reload to continue sign-out</Button>
        ) : (
          <a href={`/sign-in?retry=sign-out#${signedInAt}`} className="inline-flex min-h-11 items-center underline">Continue sign-out</a>
        )}
      </> : <>
        <p role="alert">Your information is hidden in this tab. Check your connection and try again.</p>
        <Button type="button" onClick={submitSignOut}>Retry sign-out</Button>
      </>}
    </main>
  );
  return (
    <main className="mx-auto max-w-sm space-y-4 p-6">
      <h1 className="text-lg font-semibold">{retryOnly ? "This sign-out cannot be retried" : "Your sign-in changed in another tab"}</h1>
      <p>Sign in to review any unfinished saves on this device.</p>
      <a href="/sign-in" className="inline-flex min-h-11 items-center underline">Sign in again</a>
    </main>
  );
}
