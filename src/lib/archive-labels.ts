const countLabels: Record<string, [string, string]> = {
  workoutSessions: ["workout", "workouts"],
  sessionExercises: ["planned exercise entry", "planned exercise entries"],
  completedSets: ["set", "sets"],
  sessionNotes: ["note", "notes"],
  painLogs: ["pain record", "pain records"],
  fatigueLogs: ["fatigue record", "fatigue records"],
  healthActivities: ["activity", "activities"],
  recommendations: ["recommendation", "recommendations"],
  userDecisions: ["recommendation decision", "recommendation decisions"],
  adaptationEvents: ["program adaptation", "program adaptations"],
  coachingInsights: ["saved coaching record", "saved coaching records"],
  historyImportBatches: ["import batch", "import batches"],
  importEvents: ["source import file", "source import files"],
  externalExerciseMappings: ["reviewed mapping", "reviewed mappings"],
  customExercises: ["custom exercise", "custom exercises"],
  exerciseAliases: ["exercise alias", "exercise aliases"],
  exerciseSources: ["exercise source", "exercise sources"],
  exerciseRequirements: ["exercise requirement", "exercise requirements"],
  recordVersions: ["edit-history version", "edit-history versions"],
  progressionJobs: ["progression check", "progression checks"],
  progressionJobInputSessions: ["workout used for progression checks", "workouts used for progression checks"],
  sessionCompilerProposals: ["workout proposal", "workout proposals"],
  sessionEquipmentSelectionReceipts: ["equipment selection", "equipment selections"],
  sessionEquipmentSnapshots: ["equipment record", "equipment records"],
  sessionExerciseGroups: ["exercise group", "exercise groups"],
  sessionOccurrenceMutations: ["change to a workout step", "changes to workout steps"],
  sessionOccurrences: ["workout step", "workout steps"],
  contextualNotes: ["workout observation", "workout observations"],
  contextualNoteRevisions: ["observation edit", "observation edits"],
  coachingMessages: ["Coach message", "Coach messages"],
  previouslyArchivedWorkouts: ["previously archived workout", "previously archived workouts"],
  reviewDecisions: ["review decision", "review decisions"],
  warnings: ["warning", "warnings"],
};

// Archive receipts and permanent deletion previews use separate field names.
const receiptKeys: Record<string, string> = {
  activities: "healthActivities",
  workouts: "workoutSessions",
  sets: "completedSets",
  notes: "sessionNotes",
  exerciseOccurrences: "sessionExercises",
  importBatches: "historyImportBatches",
  importFiles: "importEvents",
  reviewedMappings: "externalExerciseMappings",
};

export function archiveCountLabel(key: string, count: number) {
  const field = Object.hasOwn(receiptKeys, key) ? receiptKeys[key] : key;
  return Object.hasOwn(countLabels, field)
    ? countLabels[field][count === 1 ? 0 : 1]
    : key.replace(/([A-Z])/g, " $1").replaceAll("_", " ").toLowerCase();
}

const recordTypes: Record<string, string> = {
  workout_session: "Workout",
  health_activity: "Activity",
  completed_set: "Set",
  history_import_batch: "Import",
  activity_history: "Activity history",
  sample_history: "Sample workouts",
  ai_history: "AI and Coach history",
};

export function archiveTypeLabel(type: string) {
  return Object.hasOwn(recordTypes, type) ? recordTypes[type] : type.replaceAll("_", " ");
}
