import { z } from "zod";
import { getDb } from "@/db";
import { sensitiveJson } from "@/lib/http-security";
import { getRouteUser } from "@/lib/route-auth";
import { readSessionEquipmentGuidance } from "@/services/session-equipment-guidance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
  sessionId: z.string().uuid(),
  revision: z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.number().int().max(2_147_483_647)),
});

export async function GET(request: Request) {
  try {
    const user = await getRouteUser();
    if (!user) return sensitiveJson({ ok: false }, { status: 401 });
    const params = new URL(request.url).searchParams;
    const parsed = query.safeParse({
      sessionId: params.get("sessionId"),
      revision: params.get("revision"),
    });
    if (!parsed.success) return sensitiveJson({ ok: false }, { status: 400 });
    const guidance = await readSessionEquipmentGuidance(
      await getDb(), user.id, user.profile.unit, parsed.data.sessionId, parsed.data.revision,
    );
    return guidance
      ? sensitiveJson({ ok: true, guidance })
      : sensitiveJson({ ok: false }, { status: 409 });
  } catch {
    return sensitiveJson({ ok: false }, { status: 503 });
  }
}
