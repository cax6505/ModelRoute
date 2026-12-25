/**
 * Runs model-written JavaScript inside QuickJS compiled to WebAssembly, on a
 * separate thread.
 *
 * SECURITY: the sandbox has no network, file system, timers or access to
 * Node. Memory, stack and run time are capped. Some built-ins (such as a huge
 * sort) cannot be interrupted from inside, so the whole thread is killed if
 * it overruns. The server itself never blocks.
 */

import type { Worker } from "node:worker_threads";

const TIME_LIMIT_MS = 750;
const HARD_LIMIT_MS = 1_500;
/** Loading the thread and WebAssembly can be slow on a cold server. */
const START_LIMIT_MS = 10_000;

/** `state` has a random name, so an answer cannot tamper with its own result. */
const prelude = (state: string) => `
const ${state} = { count: 0, done: false, reachedEnd: false, error: null };
const console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
const module = { exports: {} };
const exports = module.exports;
const __show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function assert(ok, message) { ${state}.count++; if (!ok) throw new Error(message || "Assertion failed"); }
function assertEqual(actual, expected, message) {
  ${state}.count++;
  if (__show(actual) !== __show(expected)) {
    throw new Error((message ? message + ": " : "") + "expected " + __show(expected) + ", got " + __show(actual));
  }
}
`;

/** Plain CommonJS, passed to the thread as text so no bundler touches it. */
const WORKER = `
const { parentPort } = require("node:worker_threads");
const { getQuickJS, shouldInterruptAfterDeadline } = require("quickjs-emscripten");

function describe(error) {
  if (typeof error === "string") return error;
  if (error && error.message === "interrupted") return "Ran longer than ${TIME_LIMIT_MS} ms";
  return error && error.message ? (error.name || "Error") + ": " + error.message : "Unknown error";
}

function run(quickjs, source, state) {
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(32 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + ${TIME_LIMIT_MS}));
  const context = runtime.newContext();
  const failed = (handle) => {
    const error = context.dump(handle);
    handle.dispose();
    return { ok: false, error: describe(error), assertions: 0 };
  };
  try {
    const result = context.evalCode(source);
    if (result.error) return failed(result.error);
    result.value.dispose();
    const jobs = runtime.executePendingJobs();
    if (jobs.error) return failed(jobs.error);
    const read = (expression) => {
      const handle = context.unwrapResult(context.evalCode(expression));
      const value = context.dump(handle);
      handle.dispose();
      return value;
    };
    const assertions = Number(read(state + ".count"));
    if (read(state + ".done") !== true) return { ok: false, error: "Never finished", assertions };
    const error = read("((e) => e === null ? null : { name: e && e.name, message: String((e && e.message) || e) })(" + state + ".error)");
    if (error) return { ok: false, error: describe(error), assertions };
    if (read(state + ".reachedEnd") !== true) return { ok: false, error: "The code stopped before the tests ran", assertions };
    return { ok: true, assertions };
  } catch (error) {
    return { ok: false, error: describe(error), assertions: 0 };
  } finally {
    // After an out-of-memory error QuickJS can refuse to clean up.
    try { context.dispose(); runtime.dispose(); } catch {}
  }
}

getQuickJS().then((quickjs) => {
  parentPort.on("message", ({ id, source, state }) => {
    parentPort.postMessage({ id, result: run(quickjs, source, state) });
  });
  parentPort.postMessage({ ready: true });
});
`;

export interface SandboxResult {
  ok: boolean;
  error?: string;
  /** Assertions that ran. */
  assertions: number;
}

let worker: Promise<Worker> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;

async function startWorker(): Promise<Worker> {
  const { Worker } = await import("node:worker_threads");
  const thread = new Worker(WORKER, {
    eval: true,
    // The thread gets none of the server's keys.
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 64 },
  });
  // An idle sandbox must not keep the process alive.
  thread.unref();
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: Error) => {
      clearTimeout(timer);
      // Only our own listeners: Node relies on others to deliver messages.
      thread.off("message", onReady).off("error", settle).off("exit", onExit);
      if (!error) return resolve();
      void thread.terminate();
      reject(error);
    };
    const onReady = () => settle();
    const onExit = () => settle(new Error("The sandbox stopped"));
    const timer = setTimeout(
      () => settle(new Error("The sandbox did not start")),
      START_LIMIT_MS,
    );
    thread.on("message", onReady).on("error", settle).on("exit", onExit);
  });
  return thread;
}

async function runOne(source: string, state: string): Promise<SandboxResult> {
  worker ??= startWorker();
  let thread: Worker;
  try {
    thread = await worker;
  } catch (error) {
    worker = null;
    throw error;
  }
  const id = ++nextId;
  return new Promise<SandboxResult>((resolve) => {
    const finish = (result: SandboxResult, healthy: boolean) => {
      clearTimeout(timer);
      thread.off("message", onMessage).off("error", onCrash).off("exit", onCrash);
      if (!healthy) {
        worker = null;
        // An error can still arrive while it shuts down.
        thread.on("error", () => undefined);
        void thread.terminate();
      }
      resolve(result);
    };
    const stopped = (error: string) => finish({ ok: false, error, assertions: 0 }, false);
    const onCrash = () => stopped("The code crashed");
    const onMessage = (message: { id: number; result: SandboxResult }) => {
      if (message.id === id) finish(message.result, true);
    };
    const timer = setTimeout(
      () => stopped(`Ran longer than ${TIME_LIMIT_MS} ms`),
      HARD_LIMIT_MS,
    );
    thread.on("message", onMessage).on("error", onCrash).on("exit", onCrash);
    thread.postMessage({ id, source, state });
  });
}

function evaluate(source: string, state: string): Promise<SandboxResult> {
  // One at a time, so each run gets its full time allowance.
  const result = queue.then(() => runOne(source, state));
  queue = result.catch(() => undefined);
  return result;
}

/** Run code, then its tests. Only assertions made by the tests are counted. */
export function runInSandbox(code: string, tests = ""): Promise<SandboxResult> {
  const state = `__${crypto.randomUUID().replaceAll("-", "")}`;
  const body = tests ? `${code}\n;${state}.count = 0;\n${tests}` : code;
  return evaluate(
    `${prelude(state)}
     (async () => {\n${body}\n;${state}.reachedEnd = true;\n})().then(
       () => { ${state}.done = true; },
       (e) => { ${state}.error = e; ${state}.done = true; });`,
    state,
  );
}

/** Does it parse? Nothing is executed. */
export async function compiles(code: string): Promise<SandboxResult> {
  return runInSandbox(`async function __unused() {\n${code}\n}`);
}

/** Turn module or TypeScript source into plain script code. */
export function toScript(source: string, language: string): string | null {
  let code = source;
  if (/^(ts|typescript)$/i.test(language)) {
    const nodeModule = process.getBuiltinModule?.("node:module") as
      | { stripTypeScriptTypes?: (code: string) => string }
      | undefined;
    if (!nodeModule?.stripTypeScriptTypes) return null;
    try {
      code = nodeModule.stripTypeScriptTypes(code);
    } catch {
      return null;
    }
  }
  return code
    .replace(/^\s*import\s[^;]*?from\s*["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s*["'][^"']+["'];?\s*$/gm, "")
    .replace(/(^|;)\s*export\s*(?:\{[^}]*\}|\*(?:\s*as\s+\w+)?)(?:\s*from\s*["'][^"']+["'])?;?/gm, "$1")
    .replace(
      /^(\s*)export\s+default\s+(?=(?:async\s+)?function\s*\*?\s*[\w$]|class\s+(?!extends\b)[\w$])/gm,
      "$1",
    )
    // Anything else that is exported by default is a value: keep it as one.
    .replace(/^(\s*)export\s+default\s+/gm, "$1const __default = ")
    .replace(/^(\s*)export\s+(?=const|let|var|function|class|async)/gm, "$1")
    // "Run only when started directly" is never true in here.
    .replace(/\brequire\.main\s*===?\s*module\b/g, "false");
}
