/**
 * Regression test for the cross-spawn security pin (GHSA-ghv9-86vm-4v8m).
 *
 * cross-spawn is a transitive dependency (via eslint, execa and the MCP SDK),
 * declared with ^7.0.x ranges. The advisory is fixed in 7.1.0, so the lockfile
 * must resolve the package to that patched version or newer.
 *
 * This test fails on the pre-fix lockfile (7.0.6) and passes once the lockfile
 * pins 7.1.0+, guarding the security pin from regressing.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);

  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }

  return 0;
}

describe("cross-spawn CVE pin (GHSA-ghv9-86vm-4v8m)", () => {
  it("locks cross-spawn to the patched version (>= 7.1.0)", () => {
    const lockfilePath = join(__dirname, "../../package-lock.json");
    const lockfile = JSON.parse(readFileSync(lockfilePath, "utf8"));
    const pkg = lockfile.packages?.["node_modules/cross-spawn"];

    expect(pkg, "cross-spawn entry missing from package-lock.json").toBeDefined();
    expect(compareVersions(pkg.version, "7.1.0")).toBeGreaterThanOrEqual(0);
  });
});
