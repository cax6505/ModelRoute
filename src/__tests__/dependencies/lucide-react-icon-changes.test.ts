/**
 * Regression test for the lucide-react 1.83.0 icon-set update.
 *
 * lucide-react 1.83.0 removes several lab icons (`bowl-chopsticks`, `burger`,
 * `card-credit`, `football`, `pac-man-ghost`) from the published icon set.
 * The dashboard must resolve an icon set at or above 1.83.0 and must not
 * import any of the removed exports, which would break the build.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

interface LockPackage {
  version?: string;
  resolved?: string;
  integrity?: string;
}

interface Lockfile {
  lockfileVersion: number;
  packages: Record<string, LockPackage>;
}

const ICON_SET_FLOOR = "1.83.0";

const REMOVED_LAB_ICON_EXPORTS = [
  "BowlChopsticks",
  "Burger",
  "CardCredit",
  "Football",
  "PacManGhost",
] as const;

function parseVersion(version: string): [number, number, number] {
  const parts = version.split("-")[0].split(".").map((part) => Number.parseInt(part, 10));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function greaterOrEqual(version: string, floor: string): boolean {
  const [major, minor, patch] = parseVersion(version);
  const [floorMajor, floorMinor, floorPatch] = parseVersion(floor);

  if (major !== floorMajor) return major > floorMajor;
  if (minor !== floorMinor) return minor > floorMinor;
  return patch >= floorPatch;
}

function commandVersion(range: string): [number, number, number] {
  const match = /^\s*[\^~]?\s*(\d+\.\d+\.\d+)/.exec(range);
  expect(match).not.toBeNull();
  return parseVersion(match![1]);
}

function walkSourceFiles(directory: string): string[] {
  const entries = readdirSync(directory);
  const files: string[] = [];

  for (const entry of entries) {
    if (entry === "__tests__" || entry === "node_modules") continue;

    const absolute = path.join(directory, entry);
    const stats = statSync(absolute);

    if (stats.isDirectory()) {
      files.push(...walkSourceFiles(absolute));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      files.push(absolute);
    }
  }

  return files;
}

describe("lucide-react 1.83.0 icon set", () => {
  it("pins lucide-react 1.83.0 or later in the manifest and the lockfile", () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(process.cwd(), "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };
    const lockfile = JSON.parse(
      readFileSync(path.resolve(process.cwd(), "package-lock.json"), "utf8"),
    ) as Lockfile;

    const range = manifest.dependencies?.["lucide-react"];
    expect(range).toBeTruthy();
    expect(greaterOrEqual(`${commandVersion(range!).join(".")}`, ICON_SET_FLOOR)).toBe(true);

    const resolved = lockfile.packages["node_modules/lucide-react"];
    expect(resolved?.version).toBeTruthy();
    expect(greaterOrEqual(resolved!.version!, ICON_SET_FLOOR)).toBe(true);

    // The lockfile entry must describe the same release the manifest asks for.
    expect(resolved!.resolved).toContain(`lucide-react-${resolved!.version}.tgz`);
    expect(resolved!.integrity).toMatch(/^sha512-/);
  });

  it("does not import lab icons removed in 1.83.0", () => {
    const sourceRoot = path.resolve(process.cwd(), "src");
    const importers = walkSourceFiles(sourceRoot).filter((file) =>
      /from\s+["']lucide-react["']/.test(readFileSync(file, "utf8")),
    );

    expect(importers.length).toBeGreaterThan(0);

    for (const file of importers) {
      const contents = readFileSync(file, "utf8");
      for (const removed of REMOVED_LAB_ICON_EXPORTS) {
        expect(
          new RegExp(`\\b${removed}\\b`).test(contents),
          `${path.relative(process.cwd(), file)} imports removed lab icon ${removed}`,
        ).toBe(false);
      }
    }
  });
});
