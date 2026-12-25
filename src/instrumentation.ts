/** Runs once when a server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.VERCEL) return;
  const { startNightShiftSchedule } = await import("@/lib/core/nightshift");
  startNightShiftSchedule();
  const { warmUp } = await import("@/lib/warm-up");
  // Not awaited: the server should answer straight away.
  void warmUp();
}
