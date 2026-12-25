/**
 * Runs before dev, build, test and local, so a broken install is repaired
 * instead of hanging.
 *
 * On a Mac, iCloud syncs Desktop and Documents, and when the disk is nearly
 * full macOS replaces files there with empty stand-ins. Next.js then stops
 * without a word while thousands of packages download one at a time. So the
 * generated folders are marked "do not sync", and if stand-ins are found the
 * packages are installed again.
 *
 *   node scripts/check-install.mjs               check and repair
 *   node scripts/check-install.mjs --mark-only   only mark the folders
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const packages = path.join(root, "node_modules");
const cache = path.join(root, ".next");
const isMac = process.platform === "darwin";

/** Ask iCloud to leave a folder alone. The mark is on the folder itself. */
function mark(folder) {
  if (!isMac) return;
  mkdirSync(folder, { recursive: true });
  spawnSync("xattr", ["-w", "com.apple.fileprovider.ignore#P", "1", folder], { stdio: "ignore" });
}

/** True when any file is a stand-in. Reads only file details, never contents. */
function isOffloaded(folder) {
  if (!isMac || !existsSync(folder)) return false;
  const found = spawnSync("find", [folder, "-flags", "+dataless", "-print", "-quit"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  // Listing a folder that is itself a stand-in can hang, which is an answer too.
  return found.error?.code === "ETIMEDOUT" || Boolean(found.stdout?.trim());
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** The project's own files can be moved to iCloud too. Fetch them, and say so. */
function fetchSources() {
  if (!isMac) return;
  const own = ["(", "-name", "node_modules", "-o", "-name", ".next", "-o", "-name", ".git", ")", "-prune", "-o"];
  const standIns = [...own, "-type", "f", "-flags", "+dataless"];
  const options = { encoding: "utf8", timeout: 30_000, maxBuffer: 1024 ** 3 };
  const found = spawnSync("find", [root, ...standIns, "-print"], options);
  const count = (found.stdout ?? "").split("\n").filter(Boolean).length;
  if (!count) return;
  const home = path.join(process.env.HOME ?? "~", path.basename(root));
  console.warn(
    `\nmacOS moved ${count} of this project's own files to iCloud, so it may stall or fail at random.` +
      `\nTo stop this for good, keep the project outside Desktop and Documents, for example in ${home}\n`,
  );
  // Reading a stand-in brings its contents back.
  const fetched = spawnSync("find", [root, ...standIns, "-exec", "cat", "{}", "+"], {
    ...options,
    stdio: "ignore",
  });
  if (fetched.status !== 0) {
    console.error("Some files could not be fetched from iCloud. Check your connection and try again.\n");
    process.exit(1);
  }
}

/** The first package that is missing or not the version in package-lock.json. */
function outdatedPackage() {
  const locked = readJson(path.join(root, "package-lock.json")).packages;
  const wanted = { ...locked[""].dependencies, ...locked[""].devDependencies };
  return Object.keys(wanted).find((name) => {
    try {
      const installed = readJson(path.join(packages, name, "package.json")).version;
      return installed !== locked[`node_modules/${name}`]?.version;
    } catch {
      return true;
    }
  });
}

function install() {
  const result = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    console.error("\nThe packages could not be installed. Check your connection, then run: npm install\n");
    process.exit(1);
  }
}

if (process.argv.includes("--mark-only")) {
  mark(packages);
  mark(cache);
} else if (!process.env.CI && !process.env.VERCEL) {
  fetchSources();
  if (isOffloaded(cache)) rmSync(cache, { recursive: true, force: true });
  const offloaded = isOffloaded(packages);
  const outdated = offloaded ? undefined : outdatedPackage();
  if (offloaded) {
    console.log("\nmacOS moved this project's packages to iCloud. Installing them again; this takes about a minute.\n");
    rmSync(packages, { recursive: true, force: true });
  } else if (outdated) {
    console.log(`\nThe installed packages do not match package-lock.json (${outdated}). Installing them now.\n`);
  }
  // Marked before installing, so iCloud never starts on the new files.
  mark(packages);
  mark(cache);
  if (offloaded || outdated) install();
}
