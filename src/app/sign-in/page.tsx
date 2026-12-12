import type { Metadata } from "next";
import {
  auth,
  isDevLoginEnabled,
  isGitHubAuthConfigured,
  isPreviewLoginEnabled,
  signIn,
} from "@/lib/auth";
import { DeviceSessionBoundary } from "@/components/device-session-boundary";
import { workoutRehearsalLoginHint } from "@/lib/acceptance-runtime";
import { ProductLockup } from "@/components/nav/product-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PRODUCT_NAME, PRODUCT_PROMISE } from "@/lib/product-identity";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: {
  searchParams: Promise<{ retry?: string | string[] }>;
}) {
  if ((await searchParams).retry === "sign-out") {
    const session = await auth();
    if (session) {
      const at = session.lastProviderSignInAt === null ? 0 : session.lastProviderSignInAt;
      if (typeof at === "number") return <DeviceSessionBoundary key={at} signedInAt={at} retryOnly />;
    }
  }
  const hasGitHub = isGitHubAuthConfigured();
  const isDev = isDevLoginEnabled();
  const isPreview = isPreviewLoginEnabled();
  const demoEmail = isDev && !isPreview ? workoutRehearsalLoginHint() : undefined;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm border-t-4 border-t-primary shadow-[var(--shadow-soft)]">
        <CardHeader className="gap-4">
          <ProductLockup />
          <div className="border-l-2 border-primary/40 pl-3">
            <p className="text-[0.625rem] font-medium uppercase tracking-[0.12em] text-muted-foreground">
              {PRODUCT_PROMISE}
            </p>
            <CardTitle className="mt-1">Sign in</CardTitle>
            <CardDescription className="mt-1">
              {demoEmail ? "Local demo with sample workouts. Choose Dev login to continue."
                : <>Continue your private training record in {PRODUCT_NAME}.</>}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {hasGitHub && (
            <form
              action={async () => {
                "use server";
                await signIn("github", { redirectTo: "/today" });
              }}
            >
              <Button type="submit" className="w-full">
                Sign in with GitHub
              </Button>
            </form>
          )}
          {isDev && (
            <form
              className="flex flex-col gap-2"
              action={async (formData: FormData) => {
                "use server";
                await signIn("dev-login", {
                  email: isPreview
                    ? undefined
                    : String(formData.get("email") ?? ""),
                  redirectTo: "/today",
                });
              }}
            >
              {!isPreview && (
                <Input
                  name="email"
                  type="email"
                  placeholder="allowlisted email"
                  aria-label="Email"
                  defaultValue={demoEmail}
                  required
                />
              )}
              <Button type="submit" variant={demoEmail ? "default" : "outline"} className="min-h-11 w-full">
                {isPreview ? "Enter disposable preview" : "Dev login"}
              </Button>
              {isPreview && (
                <p className="text-xs text-muted-foreground">
                  Uses synthetic preview data only. Nothing here changes your
                  production training record.
                </p>
              )}
            </form>
          )}
          {!hasGitHub && !isDev && (
            <p className="text-sm text-muted-foreground">
              No sign-in provider configured. Set AUTH_GITHUB_ID /
              AUTH_GITHUB_SECRET.
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
