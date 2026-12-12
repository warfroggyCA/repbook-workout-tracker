import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgramViewer } from "@/components/program/program-viewer";
import type { ProgramPresentation } from "@/lib/program-presentation";

const presentation: ProgramPresentation = {
  program: { id: "program", name: "Three-day strength" },
  version: { id: "version", versionNo: 2 },
  days: ["Upper", "Lower", "Full"].map((name, orderIdx) => ({
    name,
    id: `template-${orderIdx}`,
    lineageId: `day-${orderIdx}`,
    orderIdx,
    notes: null,
    slots: [],
    warmupLines: [],
    intent: null,
  })),
};

describe("Saved Program", () => {
  it("uses the linked day for its panel, editor and checks, and keeps Today as the primary route", () => {
    const html = renderToStaticMarkup(
      <ProgramViewer
        presentation={presentation}
        initialSelectedId="day-2"
        editorEnabled
        dayDetails={["Upper checks", "Lower checks", "Full checks"]}
      />,
    );
    expect(html).toContain('href="/today"');
    expect(html).toContain('aria-label="More Program actions"');
    expect(html).toContain('aria-labelledby="program-day-tab-day-2"');
    expect(html).toContain('href="/program/edit?day=day-2"');
    expect(html).toContain("Full checks");
    expect(html).not.toContain("Upper checks");
    expect(html).not.toContain("Lower checks");
  });

  it("keeps the first day as the safe fallback without enabling gated actions", () => {
    const html = renderToStaticMarkup(
      <ProgramViewer
        presentation={presentation}
        initialSelectedId="invalid"
        editorEnabled={false}
      />,
    );
    expect(html).toContain('aria-labelledby="program-day-tab-day-0"');
    expect(html).not.toContain("/program/edit");
    expect(html).not.toContain("/program/compile");
    for (const path of ["library", "schedule", "muscles", "import"]) {
      expect(html).toContain(`href="/program/${path}"`);
    }
  });
});
