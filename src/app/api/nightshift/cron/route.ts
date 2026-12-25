import { timingSafeEqual } from "node:crypto";
import { errorResponse, HttpError } from "@/lib/api/http";
import { providersDue, runNightShift } from "@/lib/core/nightshift";
import { getStore } from "@/lib/store";

export const maxDuration = 60;

/** Called by Vercel Cron (see vercel.json), which sends CRON_SECRET. */
export async function GET(request: Request) {
  try {
    const secret = process.env.CRON_SECRET;
    const expected = Buffer.from(`Bearer ${secret}`);
    const actual = Buffer.from(request.headers.get("authorization") ?? "");
    if (!secret || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new HttpError(401, "unauthorized", "Set CRON_SECRET and send it as a bearer token.");
    }
    await (await getStore()).purge();
    // Vercel may start a job any time within its hour.
    const providers = providersDue(Date.now(), 150 * 60_000);
    if (!providers.length) return Response.json({ started: false, reason: "Nothing is due." });
    return Response.json(
      await runNightShift({ trigger: "cron", providers, budgetMs: 45_000 }),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
