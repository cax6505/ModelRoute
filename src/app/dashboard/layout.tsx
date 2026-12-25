import type { Metadata } from "next";
import { headers } from "next/headers";
import { sessionState } from "@/lib/middleware/auth";
import { Shell } from "./shell";

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

/** Decided on the server, so the first thing on screen is the right one. */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const received = await headers();
  const relevant = new Headers();
  // Not the origin headers: following a link here from another site is fine.
  for (const name of ["host", "cookie", "forwarded", "x-forwarded-for", "x-forwarded-host"]) {
    const value = received.get(name);
    if (value) relevant.set(name, value);
  }
  const session = sessionState(new Request("http://dashboard.invalid", { headers: relevant }));
  return <Shell initial={session}>{children}</Shell>;
}
