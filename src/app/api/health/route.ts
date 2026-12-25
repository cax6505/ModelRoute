import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Public liveness check. Reveals nothing about providers or keys. */
export async function GET() {
  try {
    await getStore();
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false, error: "The database is unavailable." }, { status: 503 });
  }
}
