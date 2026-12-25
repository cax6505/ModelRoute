/**
 * Copies the standalone build into dist/, which is what the `modelroute`
 * command runs and what gets published. Dependencies are left out: npm
 * installs them next to the package.
 */

import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const from = path.join(root, ".next", "standalone");
const to = path.join(root, "dist");

if (!existsSync(path.join(from, "server.js"))) {
  console.error("Run `npm run build` first.");
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
for (const item of ["server.js", "package.json", ".next"]) {
  cpSync(path.join(from, item), path.join(to, item), {
    recursive: true,
    // Links Next.js makes into node_modules are resolved by npm's own install.
    filter: (source) => path.basename(source) !== "node_modules" || source.includes(`${path.sep}.next${path.sep}`),
  });
}
cpSync(path.join(root, ".next", "static"), path.join(to, ".next", "static"), { recursive: true });
cpSync(path.join(root, "public"), path.join(to, "public"), { recursive: true });
console.log("dist/ is ready.");
