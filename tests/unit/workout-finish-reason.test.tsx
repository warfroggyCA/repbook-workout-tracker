import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkoutFinishReason } from "@/components/session/workout-finish-reason";

const props = {
  remaining: 1,
  reason: null,
  retained: false,
  saving: false,
  equipmentReasonAvailable: false,
  onChange: () => undefined,
};

describe("Finishing a workout early", () => {
  it("requires a deliberate choice only for remaining planned work", () => {
    expect(renderToStaticMarkup(<WorkoutFinishReason {...props} remaining={0} />)).toBe("");
    const one = renderToStaticMarkup(<WorkoutFinishReason {...props} />);
    expect(one).toContain("1 remaining planned item as not completed");
    expect(one).toContain('aria-describedby="completion-reason-scope"');
    expect(one).toContain('aria-required="true"');
    expect(one).toMatch(/<option value="" selected="">Choose a reason/);
    expect(one).not.toContain("equipment_unavailable_incompatible");

    const many = renderToStaticMarkup(
      <WorkoutFinishReason {...props} remaining={7} equipmentReasonAvailable />,
    );
    expect(many).toContain("all 7 remaining planned items as not completed");
    expect(many).toContain("equipment_unavailable_incompatible");
  });

  it("keeps the previous choice read-only while saving or retrying a retained command", () => {
    const saving = renderToStaticMarkup(
      <WorkoutFinishReason {...props} saving reason="fatigue" />,
    );
    expect(saving).toContain("disabled");
    expect(saving).toContain('value="fatigue" selected=""');

    const retained = renderToStaticMarkup(
      <WorkoutFinishReason {...props} retained reason="equipment_unavailable_incompatible" />,
    );
    expect(retained).toContain("Reason on this device");
    expect(retained).toContain('value="equipment_unavailable_incompatible" selected=""');
    expect(retained).toContain("disabled");
    expect(retained).not.toContain("Choose a reason");
    expect(retained).not.toContain("Saving marks");
    expect(retained).not.toContain("aria-describedby");
  });
});
