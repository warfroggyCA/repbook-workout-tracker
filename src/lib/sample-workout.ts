// Display text alone cannot establish provenance. Older similarly named
// workouts stay available for individual review, even on a perfect name match.
export const TEST_DATA_PREFIX = "Sample data · ";
export const SAMPLE_WORKOUT_SOURCE = "repbook_sample_v1";
export const SAMPLE_WORKOUT_KEY_PREFIX = "repbook-sample-v1:";

export function isSampleWorkout(workout: {
  id: string;
  source: string | null;
  sourceWorkoutKey: string | null;
  importBatchId: string | null;
}) {
  return (
    workout.source === SAMPLE_WORKOUT_SOURCE &&
    workout.sourceWorkoutKey === SAMPLE_WORKOUT_KEY_PREFIX + workout.id &&
    workout.importBatchId === null
  );
}

export function sampleLabel(status: "verified" | "uncertain" | undefined) {
  if (status === "verified") return "[Verified sample] ";
  if (status === "uncertain") return "[Uncertain sample status] ";
  return "";
}
