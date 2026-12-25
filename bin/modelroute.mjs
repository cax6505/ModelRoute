#!/usr/bin/env node
/**
 * Starts ModelRoute on your own machine: `modelroute`, or `npm run local`
 * from a clone. Data and saved keys live in ~/.modelroute.
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP = `Usage: modelroute [options]

  -p, --port <number>   Port to use (default 3000, or the next free one)
      --no-open         Do not open the browser
  -v, --version         Print the version
  -h, --help            Show this help

Data and saved keys are kept in ~/.modelroute. Set MODELROUTE_DATA_DIR to
keep them somewhere else.`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

let options;
try {
  options = parseArgs({
    options: {
      port: { type: "string", short: "p" },
      "no-open": { type: "boolean" },
      version: { type: "boolean", short: "v" },
      help: { type: "boolean", short: "h" },
    },
  }).values;
} catch (error) {
  fail(`${error.message}\n\n${HELP}`);
}

if (options.help) {
  console.log(HELP);
  process.exit(0);
}
if (options.version) {
  console.log(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version);
  process.exit(0);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  fail(`ModelRoute needs Node 22.13 or newer. This is ${process.version}.`);
}

const server = path.join(root, "dist", "server.js");
if (!existsSync(server)) fail("ModelRoute is not built yet. Run: npm run local");

// In a clone, use the same .env.local as `npm run dev`. Real variables win.
const envFile = path.join(root, ".env.local");
const password = process.env.MODELROUTE_DASHBOARD_API_KEY;
if (existsSync(envFile)) process.loadEnvFile(envFile);
// A password in the file is for hosting. On your own computer the dashboard
// opens without one, unless you set it for this command.
if (!password) delete process.env.MODELROUTE_DASHBOARD_API_KEY;

const canListen = (port, host) =>
  new Promise((resolve) => {
    const probe = createServer();
    // A computer without IPv6 has nothing listening there either.
    probe.once("error", (error) => resolve(error.code !== "EADDRINUSE" && error.code !== "EACCES"));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });

/** "localhost" can mean either address, and another app may hold just one. */
const isFree = async (port) =>
  (await canListen(port, "127.0.0.1")) && (await canListen(port, "::1"));

async function choosePort() {
  if (options.port !== undefined) {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) fail(`"${options.port}" is not a port number.`);
    if (!(await isFree(port))) fail(`Port ${port} is already in use.`);
    return port;
  }
  for (let port = 3000; port < 3020; port++) if (await isFree(port)) return port;
  return fail("Ports 3000 to 3019 are all in use. Choose one with --port.");
}

const port = await choosePort();
const url = `http://localhost:${port}`;
const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", server], {
  stdio: ["ignore", "ignore", "inherit"],
  env: {
    ...process.env,
    NODE_ENV: "production",
    MODELROUTE_LOCAL: "1",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
  },
});
child.once("exit", (code, signal) => process.exit(signal ? 0 : (code ?? 1)));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));

const deadline = Date.now() + 30_000;
while (!(await fetch(`${url}/api/health`).then((reply) => reply.ok, () => false))) {
  if (Date.now() > deadline) {
    child.kill();
    fail("ModelRoute did not start within 30 seconds.");
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
}

console.log(`
ModelRoute is running.

  Dashboard   ${url}/dashboard
  API         ${url}/v1${password ? "" : "   (no key needed from this computer)"}

Press Ctrl+C to stop.`);

if (!options["no-open"]) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [`${url}/dashboard`]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", `${url}/dashboard`]]
        : ["xdg-open", [`${url}/dashboard`]];
  // No browser is fine: the address is printed above.
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
