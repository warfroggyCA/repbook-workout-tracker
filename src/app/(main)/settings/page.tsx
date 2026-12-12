import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  barbellConfigs,
  equipmentDefinitions,
  equipmentItems,
  plateInventory,
} from "@/db/schema";
import { getCurrentUser } from "@/lib/user";
import { EquipmentInventory } from "@/components/equipment/equipment-inventory";
import { FontSizeControl } from "@/components/settings/font-size-control";
import { RestAlertPreferenceControl } from "@/components/settings/rest-alert-preference-control";
import { TestDataControls } from "@/components/history/test-data-controls";
import { getSampleHistoryArchivePreview } from "@/services/archive";
import { normalizeFontSize } from "@/lib/font-size";
import { TimezoneControl } from "@/components/settings/timezone-control";
import { AIHistoryControls } from "@/components/settings/ai-history-controls";
import { getAIHistoryArchivePreview } from "@/services/ai-privacy";
import { groupEquipmentInventory } from "@/lib/equipment-families";
import { SignOutControl } from "@/components/settings/sign-out-control";
import { isSettingsManagementEnabled } from "@/lib/settings-management-feature";
import { EquipmentSaveNotice } from "@/components/settings/equipment-save-notice";
import { Button } from "@/components/ui/button";
import { Pencil, ClipboardList } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/product-identity";
import { PRODUCT_VERSION } from "@/lib/product-version";

export default async function SettingsPage(props: PageProps<"/settings">) {
  const searchParams = await props.searchParams;
  const savedParam = searchParams["equipment-saved"];
  const equipmentSaved =
    savedParam === "updated" || savedParam === "unchanged" ? savedParam : null;
  const managementEnabled = isSettingsManagementEnabled();
  const user = await getCurrentUser();
  const db = await getDb();
  const [
    equipment,
    plates,
    bars,
    samplePreview,
    aiHistoryPreview,
  ] = await Promise.all([
    db
      .select({
        id: equipmentItems.id,
        type: equipmentItems.type,
        label: equipmentItems.label,
        quantity: equipmentItems.quantity,
        attrs: equipmentItems.attrs,
        definitionLabel: equipmentDefinitions.label,
        definitionDescription: equipmentDefinitions.description,
      })
      .from(equipmentItems)
      .leftJoin(
        equipmentDefinitions,
        eq(equipmentItems.definitionId, equipmentDefinitions.id)
      )
      .where(
        and(
          eq(equipmentItems.userId, user.id),
          eq(equipmentItems.available, true)
        )
      ),
    db.query.plateInventory.findMany({
      where: eq(plateInventory.userId, user.id),
    }),
    db.query.barbellConfigs.findMany({
      where: eq(barbellConfigs.userId, user.id),
    }),
    getSampleHistoryArchivePreview(db, user.id),
    getAIHistoryArchivePreview(db, user.id),
  ]);
  const equipmentGroups = groupEquipmentInventory({
    items: equipment,
    plates,
    bars,
    profileUnit: user.profile.unit,
  });

  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 p-4 sm:p-6 lg:p-8">
      <header className="mb-1">
        <p className="text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
          Preferences and safeguards
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          Settings
        </h1>
        <nav aria-label="Settings shortcuts" className="mt-1 flex flex-wrap gap-x-5 text-sm font-medium text-primary">
          <a href="#settings-equipment-heading" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
            Equipment
          </a>
          <a href="#settings-data-heading" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
            Privacy and recovery
          </a>
        </nav>
      </header>

      <section className="rounded-xl border bg-card p-4 shadow-[var(--shadow-soft)]">
        <h2 className="mb-1 text-sm font-medium">App size</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          Scale text, controls, spacing, and navigation together. This setting is
          saved to your profile and follows you across sessions and devices.
        </p>
        <FontSizeControl
          profileSize={normalizeFontSize(user.profile.fontSize)}
        />
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-[var(--shadow-soft)]">
        <h2 className="mb-1 text-sm font-medium">Rest timer alert</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          Choose how this browser/device should request a cue when rest ends.
          The visible ready state is always the reliable signal.
        </p>
        <RestAlertPreferenceControl />
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-[var(--shadow-soft)]">
        <h2 className="mb-1 text-sm font-medium">Profile</h2>
        <p className="text-sm text-muted-foreground">{user.email}</p>
        <p className="text-sm text-muted-foreground">
          {user.profile.experience} · {user.profile.weeklyFrequency}×/week ·{" "}
          {user.profile.sessionLengthMin} min · {user.profile.unit}
        </p>
        <TimezoneControl current={user.profile.timezone} />
        {managementEnabled && (
          <div className="mt-3">
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              render={<Link href="/settings/setup" />}
              nativeButton={false}
            >
              <ClipboardList className="size-4" /> Review setup
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">
              Walk through your saved profile, equipment, constraints, coaching
              preferences, and Program using your current information.
            </p>
          </div>
        )}
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-[var(--shadow-soft)]">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h2
            id="settings-equipment-heading"
            tabIndex={-1}
            className="scroll-mt-6 text-sm font-medium"
          >
            Equipment
          </h2>
          {managementEnabled && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              render={<Link href="/settings/equipment" />}
              nativeButton={false}
            >
              <Pencil className="size-4" /> Manage equipment
            </Button>
          )}
        </div>
        {equipmentSaved && <EquipmentSaveNotice result={equipmentSaved} />}
        <p className="mb-3 mt-2 text-xs leading-5 text-muted-foreground">
          Expand an equipment group to see your items and quantities. Bodyweight exercises are always available; you do not need to add them.
        </p>
        <EquipmentInventory groups={equipmentGroups} />
      </section>

      <section className="rounded-xl border bg-card p-4 shadow-[var(--shadow-soft)]">
        <h2 id="settings-data-heading" tabIndex={-1} className="scroll-mt-6 text-sm font-medium">
          Data management
        </h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          Manage what Coach keeps, back up your workouts or restore a saved copy.
        </p>
        <div className="mt-3 divide-y rounded-lg border">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3">
            <span className="text-sm">AI and Coach history</span>
            <AIHistoryControls preview={aiHistoryPreview} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 p-3">
            <span className="text-sm">Test data</span>
            <TestDataControls
              testSessionCount={samplePreview.workouts}
              samplePreview={samplePreview.workouts > 0 ? samplePreview : null}
            />
          </div>
          {[
            ["Export and backup", "/export"],
            ["Archive and restore", "/archive"],
            ["Recovery and snapshots", "/recovery"],
            ["Audit history", "/settings/audit"],
          ].map(([label, href]) => (
            <Link
              key={href}
              href={href}
              className="flex min-h-12 items-center justify-between gap-3 p-3 text-sm hover:bg-muted/40"
            >
              {label}<span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      </section>

      <SignOutControl ownerId={user.id} />

      <p className="text-center text-xs text-muted-foreground">
        {PRODUCT_NAME} v{PRODUCT_VERSION}
      </p>
    </main>
  );
}
