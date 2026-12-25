import type { Metadata } from "next";
import { headers } from "next/headers";
import { isServerless } from "@/lib/config/runtime";
import { authorizeOwner } from "@/lib/middleware/auth";
import { Shell } from "./shell";

export const metadata: Metadata = { title: "Dashboard", robots: { index: false } };

/**
 * Whether this is the owner is decided on the server, so the first thing on
 * screen is the right one. On Vercel it never is, and not reading the headers
 * there lets every page be built once and served from nearby.
 */
export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  if (isServerless()) return <Shell owner={false}>{children}</Shell>;
  const received = await headers();
  const relevant = new Headers();
  // Not the origin headers: following a link here from another site is fine.
  for (const name of ["host", "forwarded", "x-forwarded-for", "x-forwarded-host"]) {
    const value = received.get(name);
    if (value) relevant.set(name, value);
  }
  const { ok } = authorizeOwner(new Request("http://dashboard.invalid", { headers: relevant }));
  return <Shell owner={ok}>{children}</Shell>;
}
