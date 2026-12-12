import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { getEditableActivity } from "@/services/activity-writes";
import { getCurrentUser } from "@/lib/user";
import {
  buildActivityHistoryHref,
  firstSearchParam,
  parseHistoryCalendarDate,
  parseHistoryCalendarView,
  parseHistoryInsightLens,
  parseHistoryView,
  type SearchParamValue,
} from "@/lib/history-navigation";
import { parseHistoryRange } from "@/services/history-report";
import { ActivityForm } from "@/components/activity/activity-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

type EditActivityPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    range?: SearchParamValue;
    view?: SearchParamValue;
    lens?: SearchParamValue;
    calendarView?: SearchParamValue;
    calendarDate?: SearchParamValue;
  }>;
};

export default async function EditActivityPage(props: EditActivityPageProps) {
  const { id } = await props.params;
  const query = await props.searchParams;
  const context = {
    range: parseHistoryRange(firstSearchParam(query.range)),
    view: parseHistoryView(query.view),
    lens: parseHistoryInsightLens(query.lens),
    calendarView: parseHistoryCalendarView(query.calendarView),
    calendarDate: parseHistoryCalendarDate(query.calendarDate),
  };
  const user = await getCurrentUser();
  if (!z.string().uuid().safeParse(id).success) notFound();
  const review = await getEditableActivity(await getDb(), user.id, id);
  if (!review) notFound();

  const detailHref = buildActivityHistoryHref(id, context);

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 p-4 sm:p-6 lg:p-8">
      <header>
        <Button
          render={<Link href={detailHref} />}
          nativeButton={false}
          variant="ghost"
          className="-ml-2 mb-2"
        >
          <ArrowLeft className="size-4" /> Activity
        </Button>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Edit activity
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Update the measurements without affecting workout order or progression.
        </p>
      </header>

      <Card>
        <CardContent>
          <ActivityForm
            key={id}
            activityId={id}
            review={review}
            successHref={detailHref}
            cancelHref={detailHref}
          />
        </CardContent>
      </Card>
    </main>
  );
}
