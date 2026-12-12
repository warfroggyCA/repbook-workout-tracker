"use client";

import { useEffect, useRef } from "react";
import { reviewDecisionAnchor } from "@/lib/history-navigation";

// A client-side return from History can leave the matching decision hidden
// in a closed disclosure even when the address already has the correct hash.
export function DecisionReturn() {
  const notice = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const fallback = notice.current;
    if (!fallback) return;
    function reveal() {
      if (!fallback) return;
      fallback.hidden = true;
      const prefix = "#recommendation-";
      if (!window.location.hash.startsWith(prefix)) return;
      const anchor = reviewDecisionAnchor(window.location.hash.slice(prefix.length));
      if (!anchor) return;
      const target = document.getElementById(anchor);
      if (!target) {
        fallback.hidden = false;
        fallback.focus();
        return;
      }
      const details = target.closest("details");
      if (details) details.open = true;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    }
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);

  return (
    <p ref={notice} hidden role="status" tabIndex={-1} className="scroll-mt-20 rounded-lg border p-3 text-sm">
      This decision is no longer in the list. You can still review the other decisions below.
    </p>
  );
}
