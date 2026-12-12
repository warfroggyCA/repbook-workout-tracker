"use client";

import type { ReactNode } from "react";
import { Fragment, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { BottomTabs } from "@/components/nav/bottom-tabs";
import { cn } from "@/lib/utils";

const SIDEBAR_STORAGE_KEY = "workout-sidebar-collapsed";
const SIDEBAR_EVENT = "workout-sidebar-change";

function getSidebarSnapshot() {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function getServerSnapshot() {
  return false;
}

function subscribeToSidebar(onStoreChange: () => void) {
  window.addEventListener(SIDEBAR_EVENT, onStoreChange);
  window.addEventListener("storage", onStoreChange);
  return () => {
    window.removeEventListener(SIDEBAR_EVENT, onStoreChange);
    window.removeEventListener("storage", onStoreChange);
  };
}

export function MainShell({
  children,
  deviceSaves,
  userName,
  userEmail,
}: {
  children: ReactNode;
  deviceSaves: ReactNode;
  userName?: string;
  userEmail?: string;
}) {
  const pathname = usePathname();
  const workoutMode = pathname?.startsWith("/session/") ?? false;
  const sidebarCollapsed = useSyncExternalStore(
    subscribeToSidebar,
    getSidebarSnapshot,
    getServerSnapshot
  );

  // Only the live logger measures a dock. On other pages, floating queue
  // controls could cover the last action even at the end of the scroll.
  // Today has its own Resume status. Keep its primary action steady while
  // local copies load and clear. Keys keep the sync workers mounted.
  const saves = (
    <div key="saves" className={workoutMode ? "contents" : "device-save-actions"}>
      {deviceSaves}
    </div>
  );
  const page = <Fragment key="page">{children}</Fragment>;

  function toggleSidebar() {
    try {
      localStorage.setItem(
        SIDEBAR_STORAGE_KEY,
        sidebarCollapsed ? "false" : "true"
      );
    } catch {
      // The sidebar still changes for this tab when storage is unavailable.
    }
    window.dispatchEvent(new Event(SIDEBAR_EVENT));
  }

  return (
    <div
      className={cn(
        "ui-motion-drawer min-h-dvh overflow-x-clip bg-background transition-none lg:transition-[padding]",
        workoutMode && "one-next-workout-shell",
        sidebarCollapsed
          ? "lg:pl-[64px] lg:[--main-sidebar-width:64px]"
          : "lg:pl-[224px] lg:[--main-sidebar-width:224px]"
      )}
    >
      <BottomTabs
        userName={userName}
        userEmail={userEmail}
        collapsed={sidebarCollapsed}
        onCollapseToggle={toggleSidebar}
      />
      <div className="mx-auto min-h-dvh max-w-[1180px] pb-20 lg:pb-8">
        {pathname === "/today" ? [page, saves] : [saves, page]}
      </div>
    </div>
  );
}
