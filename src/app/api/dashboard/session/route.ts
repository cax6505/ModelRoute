import { z } from "zod";
import { errorResponse, HttpError, readBody } from "@/lib/api/http";
import {
  createSession,
  isSameOrigin,
  matchesPassword,
  renewedSession,
  sessionCookie,
  sessionState,
  withinRate,
} from "@/lib/middleware/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const renewed = renewedSession(request);
  return Response.json(sessionState(request), {
    headers: renewed ? { "Set-Cookie": renewed } : {},
  });
}

export async function POST(request: Request) {
  try {
    if (!isSameOrigin(request)) {
      throw new HttpError(403, "forbidden", "Sign in from the dashboard itself.");
    }
    const { key } = await readBody(request, z.object({ key: z.string().max(500) }));
    const address = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "direct";
    const [perAddress, overall] = await Promise.all([
      withinRate(`login:${address.slice(0, 64)}`, 8),
      withinRate("login", 100),
    ]);
    if (!perAddress.ok || !overall.ok) {
      throw new HttpError(429, "rate_limited", "Too many attempts. Wait a minute and try again.", {
        "Retry-After": "60",
      });
    }
    if (!matchesPassword(key)) {
      throw new HttpError(401, "unauthorized", "That password is not right.");
    }
    return Response.json(
      { authenticated: true },
      { headers: { "Set-Cookie": sessionCookie(createSession(), request) } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  return Response.json(
    { authenticated: false },
    { headers: { "Set-Cookie": sessionCookie("", request) } },
  );
}
