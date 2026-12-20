import { workoutRehearsalLoginHint } from "@/lib/acceptance-runtime";
import { MainShell } from "@/components/nav/main-shell";
import { FontSizeInitializer } from "@/components/settings/font-size-initializer";
import { normalizeFontSize } from "@/lib/font-size";
import { DeviceSessionBoundary } from "@/components/device-session-boundary";
import { getCurrentUser, readCurrentSession } from "@/lib/user";
import { Toaster } from "@/components/ui/sonner";
import { LiveCoachOutboxSync } from "@/components/session/live-coach-outbox-sync";
import { after } from "next/server";
import { getDb } from "@/db";
import { processProgressionJob } from "@/services/progression-jobs";
import { WorkoutSetOutboxSync } from "@/components/session/workout-set-outbox-sync";
import { OccurrenceMutationOutboxSync } from "@/components/session/occurrence-mutation-outbox-sync";
import { ContextualNoteProvider } from "@/components/contextual-notes/contextual-note-provider";
import { WorkoutCommandQueueSync } from "@/components/session/workout-command-queue-sync";
import { DeploymentUpdateNotice } from "@/components/deployment-update-notice";

export default async function MainLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getCurrentUser();
  const signedInAt = (await readCurrentSession()).lastProviderSignInAt ?? 0;
  after(async () => {
    try {
      const db = await getDb();
      await processProgressionJob(db, undefined, { userId: user.id });
    } catch {
      // The durable job remains visible to recovery checks and will be retried
      // on a later authenticated request.
    }
  });
  return (
    <DeviceSessionBoundary key={signedInAt} signedInAt={signedInAt}>
      <FontSizeInitializer
        profileSize={normalizeFontSize(user.profile.fontSize)}
      />
      <MainShell
        userName={user.name ?? undefined}
        userEmail={user.email}
        deviceSaves={
          <>
            <WorkoutSetOutboxSync ownerId={user.id} />
            <OccurrenceMutationOutboxSync ownerId={user.id} />
            <LiveCoachOutboxSync ownerId={user.id} />
          </>
        }
      >
        {workoutRehearsalLoginHint() && (
          <p className="bg-amber-100 px-3 py-1 text-center text-sm font-medium text-amber-950">
            Practice mode · Local sample workouts only
          </p>
        )}
        <DeploymentUpdateNotice />
        <ContextualNoteProvider ownerId={user.id}>
          <WorkoutCommandQueueSync ownerId={user.id} />
          {children}
        </ContextualNoteProvider>
      </MainShell>
      <Toaster position="top-center" richColors />
    </DeviceSessionBoundary>
  );
}
