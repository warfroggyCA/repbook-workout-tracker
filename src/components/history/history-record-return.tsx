"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { historyRecordAnchor } from "@/lib/history-navigation";

// An edit may move a record out of a filtered view while its workout is open.
export function HistoryRecordReturn({ allRecordsHref }: { allRecordsHref: string }) {
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = notice.current;
    if (!element) return;
    function checkReturn() {
      if (!element) return;
      const row = historyRecordAnchor(window.location.hash.slice(1));
      element.hidden = !row || !!document.getElementById(row);
      if (!element.hidden) element.focus();
    }
    checkReturn();
    window.addEventListener("hashchange", checkReturn);
    return () => window.removeEventListener("hashchange", checkReturn);
  }, [allRecordsHref]);

  return (
    <div ref={notice} hidden tabIndex={-1} role="status" className="scroll-mt-40 min-[22rem]:scroll-mt-28 sm:scroll-mt-20 rounded-xl border p-3 text-sm">
      This record is outside the current list.{" "}
      <Link href={allRecordsHref} prefetch={false} className="font-medium text-primary underline">
        Show all exercises and dates
      </Link>
    </div>
  );
}
