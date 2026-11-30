import { describe, expect, it } from "vitest";
import { handheldLoadPresentation } from "@/lib/focused-workout";

describe("handheld weight wording", () => {
  it("names a proven per-implement convention without assuming two implements", () => {
    expect(handheldLoadPresentation({ loadType: "dumbbell", loadSemantics: "per_implement" }))
      .toEqual({ label: "Weight per dumbbell", explanation: "Enter one dumbbell’s weight. Do not add a pair together." });
  });
  it("does not change an existing total into per-hand weight", () => {
    expect(handheldLoadPresentation({ loadType: "kettlebell", loadSemantics: "total" })?.label)
      .toBe("Total weight");
  });
  it("keeps ambiguous historical meaning explicit and does not infer it from the equipment", () => {
    expect(handheldLoadPresentation({ loadType: "dumbbell", loadSemantics: "legacy_unknown" })?.explanation)
      .toContain("No per-hand or combined amount is calculated");
    expect(handheldLoadPresentation({ loadType: "barbell", loadSemantics: "total" })).toBeNull();
  });
});
