import type { PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BulkActivityArchiveButton } from "@/components/history/bulk-activity-archive-button";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/actions/activities", () => ({ resetActivityHistory: vi.fn() }));
vi.mock("@/app/actions/archive", () => ({ restoreArchiveOperation: vi.fn() }));
vi.mock("@/components/ui/dialog", () => {
  // Inline the portal content for server-rendered scope and label checks.
  const Wrapper = ({ children }: PropsWithChildren) => <div>{children}</div>;
  return {
    Dialog: Wrapper, DialogClose: Wrapper, DialogContent: Wrapper,
    DialogDescription: Wrapper, DialogFooter: Wrapper, DialogHeader: Wrapper,
    DialogTitle: Wrapper, DialogTrigger: Wrapper,
  };
});

describe("bulk activity archive scope", () => {
  const preview = {
    activities: 2, earliest: "2026-07-01", latest: "2026-07-04", fingerprint: "a".repeat(64),
  };

  it("labels manual activities across all date filters and keeps the confirmation private", () => {
    const markup = renderToStaticMarkup(<BulkActivityArchiveButton preview={preview} />);
    expect(markup).toContain("Archive all manual activities");
    expect(markup).toContain("outside your current filters");
    expect(markup).toContain("Workouts and imported activities");
    expect(markup).toContain("2 manual activities · 2026-07-01 to 2026-07-04");
    expect(markup).toContain("Archive 2 activities");
    expect(markup).not.toContain(preview.fingerprint);
  });

  it("shows missing dates and hides an empty scope", () => {
    const single = { ...preview, activities: 1, earliest: null, latest: null };
    const markup = renderToStaticMarkup(<BulkActivityArchiveButton preview={single} />);
    expect(markup).toContain("1 manual activity · Some local dates are unavailable");
    expect(markup).toContain("Archive 1 activity");
    expect(renderToStaticMarkup(
      <BulkActivityArchiveButton preview={{ ...single, activities: 0 }} />,
    )).toBe("");
  });
});
