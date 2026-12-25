/**
 * Checks an answer before it is trusted.
 *
 * Only checks with a definite right answer live here. When nothing can be
 * checked the result is "unchecked", never a guess.
 */

import { Validator, type Schema } from "@cfworker/json-schema";
import { compiles, runInSandbox, toScript } from "./sandbox";
import type {
  CheckResult,
  ResponseFormat,
  TaskType,
  Verification,
  VerifySpec,
} from "./types";

export interface VerifyInput {
  spec: VerifySpec;
  taskType: TaskType;
  prompt: string;
  /** Everything the model was given to read. Defaults to the prompt. */
  source?: string;
  answer: string;
  finishReason: string;
  /** The caller set its own output limit, so a cut-off answer is expected. */
  callerLimitedTokens?: boolean;
}

/** Merge the request's response_format into its verification settings. */
export function resolveSpec(
  spec: VerifySpec | undefined,
  format: ResponseFormat | undefined,
): VerifySpec {
  const resolved: VerifySpec = { ...(spec ?? { mode: "auto" }) };
  if (format?.type === "json_object") resolved.json = true;
  if (format?.type === "json_schema") {
    resolved.json = true;
    resolved.jsonSchema ??= format.json_schema?.schema;
  }
  if (resolved.jsonSchema) resolved.json = true;
  return resolved;
}

export async function verifyAnswer(input: VerifyInput): Promise<Verification> {
  const { spec, answer } = input;
  if (spec.mode === "off") return { status: "unchecked", checks: [] };

  // Basic health: these can fail an answer but never prove it right.
  const basics: CheckResult[] = [];
  if (!answer.trim()) {
    basics.push(fail("Has an answer", "The model returned nothing."));
  } else if (input.finishReason === "length" && !input.callerLimitedTokens) {
    basics.push(fail("Is complete", "The answer was cut off."));
  }
  if (basics.length) return { status: "failed", checks: basics };

  const checks: CheckResult[] = [
    ...jsonChecks(input),
    ...containsChecks(input),
    ...(await codeChecks(input)),
    ...placeholderChecks(input),
    ...lengthChecks(input),
  ];
  if (!checks.length) return { status: "unchecked", checks: [] };
  return {
    status: checks.every((check) => check.passed) ? "passed" : "failed",
    checks,
  };
}

const pass = (name: string, detail: string): CheckResult => ({
  name,
  passed: true,
  detail,
});
const fail = (name: string, detail: string): CheckResult => ({
  name,
  passed: false,
  detail: detail.slice(0, 300),
});

// ─── JSON ────────────────────────────────────────────────────

/** The answer as JSON, allowing for a surrounding code fence. */
export function parseJsonAnswer(answer: string): unknown {
  const text = answer.trim();
  try {
    return JSON.parse(text);
  } catch {
    const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/i)?.[1];
    if (fenced === undefined) return undefined;
    try {
      return JSON.parse(fenced);
    } catch {
      return undefined;
    }
  }
}

function jsonChecks(input: VerifyInput): CheckResult[] {
  const { spec, taskType, answer, prompt } = input;
  const wanted =
    spec.json || (taskType === "extraction" && /\bjson\b/i.test(prompt));
  const value = parseJsonAnswer(answer);
  if (value === undefined) {
    return wanted ? [fail("Valid JSON", "The answer is not valid JSON.")] : [];
  }
  const structured = typeof value === "object" && value !== null;
  if (!wanted && !(taskType === "extraction" && structured)) return [];

  const checks = [pass("Valid JSON", "The answer parses as JSON.")];
  if (spec.jsonSchema) checks.push(schemaCheck(value, spec.jsonSchema));
  if (taskType === "extraction" && structured) {
    const invented = inventedValues(value, input.source ?? prompt);
    checks.push(
      invented.length
        ? fail(
            "Values come from the source",
            `Not in the source text: ${invented.slice(0, 5).join(", ")}`,
          )
        : pass(
            "Values come from the source",
            "Every number and address appears in the source text.",
          ),
    );
  }
  return checks;
}

function schemaCheck(value: unknown, schema: unknown): CheckResult {
  try {
    const result = new Validator(schema as Schema, "2020-12", false).validate(value);
    if (result.valid) {
      return pass("Matches the schema", "Every field has the right shape.");
    }
    const worst = result.errors[result.errors.length - 1];
    return fail(
      "Matches the schema",
      `${worst?.instanceLocation ?? "#"}: ${worst?.error ?? "does not match"}`,
    );
  } catch (error) {
    return fail(
      "Matches the schema",
      `The schema could not be used: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
}

const numericTokens = (text: string) =>
  (text.replace(/(\d)[,\s](?=\d{3}\b)/g, "$1").match(/\d+/g) ?? []).map(
    (token) => token.replace(/^0+(?=\d)/, ""),
  );

/**
 * Extracted numbers, IDs and addresses have to exist in the source. Plain
 * words are ignored because rewording them is often legitimate.
 */
export function inventedValues(value: unknown, source: string): string[] {
  const lower = source.toLowerCase();
  const known = new Set(numericTokens(source));
  const invented: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (node && typeof node === "object") return Object.values(node).forEach(visit);
    if (typeof node !== "string" && typeof node !== "number") return;
    const text = String(node);
    if (lower.includes(text.toLowerCase())) return;
    if (/\S+@\S+/.test(text)) {
      invented.push(text);
      return;
    }
    const isDate = typeof node === "string" && /^\d{4}-\d{2}-\d{2}/.test(text);
    const missing = numericTokens(text).filter((token, index) => {
      if (known.has(token)) return false;
      // A written month ("March") legitimately becomes a number, and a
      // plain date gains a midnight time.
      if (isDate && (index === 1 || token === "0")) return false;
      // $150k extracted as 150000.
      const thousands = token.match(/^(\d+)000$/)?.[1];
      if (thousands && new RegExp(`\\b${thousands}\\s*k\\b`, "i").test(source)) {
        return false;
      }
      // 149.5 for $149.50: compare without trailing zeros.
      return ![...known].some(
        (item) => index > 0 && item.replace(/0+$/, "") === token.replace(/0+$/, ""),
      );
    });
    if (missing.length) invented.push(text);
  };
  visit(value);
  return invented;
}

// ─── Required text ───────────────────────────────────────────

function containsChecks({ spec, answer }: VerifyInput): CheckResult[] {
  if (!spec.contains?.length) return [];
  const lower = answer.toLowerCase();
  const missing = spec.contains.filter(
    (text) => !lower.includes(text.toLowerCase()),
  );
  return [
    missing.length
      ? fail("Contains required text", `Missing: ${missing.join(", ")}`)
      : pass("Contains required text", "All required text is present."),
  ];
}

// ─── Code ────────────────────────────────────────────────────

export function codeBlocks(answer: string) {
  return [...answer.matchAll(/```([\w+-]*)[^\n]*\n([\s\S]*?)```/g)].map(
    ([, language, code]) => ({ language: language.toLowerCase(), code }),
  );
}

const SCRIPT_LANGUAGES = ["js", "javascript", "mjs", "ts", "typescript"];

async function codeChecks(input: VerifyInput): Promise<CheckResult[]> {
  try {
    return await runCodeChecks(input);
  } catch {
    // The sandbox itself could not start. That is not the model's fault,
    // but tests that were asked for must not silently count as passed.
    return input.spec.tests
      ? [fail("Passes your tests", "The test sandbox could not start on this server.")]
      : [];
  }
}

async function runCodeChecks(input: VerifyInput): Promise<CheckResult[]> {
  const { spec, taskType, answer } = input;
  if (!spec.tests && taskType !== "code_generation") return [];
  const blocks = codeBlocks(answer);
  const scripts = blocks.filter((block) =>
    SCRIPT_LANGUAGES.includes(block.language),
  );

  if (spec.tests) {
    const candidates = scripts.length
      ? scripts
      : blocks.filter((block) => !block.language);
    // An answer without fences may be the code itself.
    const source = candidates.length
      ? candidates
      : blocks.length
        ? []
        : [{ language: "js", code: answer }];
    if (!source.length) {
      return [fail("Passes your tests", "No JavaScript was found in the answer.")];
    }
    const longest = source.reduce((a, b) => (b.code.length > a.code.length ? b : a));
    const script = toScript(longest.code, longest.language);
    if (script === null) {
      return [fail("Passes your tests", "The TypeScript could not be converted.")];
    }
    const result = await runInSandbox(script, spec.tests);
    if (result.ok && result.assertions === 0) {
      return [
        fail("Passes your tests", "The tests made no assertions. Use assert() or assertEqual()."),
      ];
    }
    return [
      result.ok
        ? pass("Passes your tests", `${result.assertions} assertions passed.`)
        : fail("Passes your tests", result.error ?? "The tests failed."),
    ];
  }

  if (!scripts.length) return [];
  const longest = scripts.reduce((a, b) => (b.code.length > a.code.length ? b : a));
  const script = toScript(longest.code, longest.language);
  // JSX, enums and similar are valid but not checkable here.
  if (script === null || /<[A-Z][\w.]*[\s/>]|<\/\w+>|<>/.test(script)) return [];
  const result = await compiles(script);
  return [
    result.ok
      ? pass("Code compiles", "The JavaScript has no syntax errors.")
      : fail("Code compiles", result.error ?? "Syntax error"),
  ];
}

// ─── Translation ─────────────────────────────────────────────

const PLACEHOLDER =
  /\{\{?\s*[\w.]+\s*\}?\}|%(?:\d+\$)?[sd@]|\$\{[\w.]+\}|https?:\/\/[^\s"'<>)]+/g;

function placeholderChecks({ taskType, prompt, answer }: VerifyInput): CheckResult[] {
  if (taskType !== "translation") return [];
  const needed = [...new Set(prompt.match(PLACEHOLDER) ?? [])].map((item) =>
    item.replace(/[.,;:!?]+$/, ""),
  );
  if (!needed.length) return [];
  const missing = needed.filter((item) => !answer.includes(item));
  return [
    missing.length
      ? fail("Keeps placeholders and links", `Missing: ${missing.join(", ")}`)
      : pass("Keeps placeholders and links", `All ${needed.length} were kept.`),
  ];
}

// ─── Length and format the prompt asked for ──────────────────

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const countWords = (text: string) =>
  text.replace(/[*_#>`|-]+/g, " ").split(/\s+/).filter(Boolean).length;

function lengthChecks({ taskType, prompt, answer }: VerifyInput): CheckResult[] {
  if (["code_generation", "extraction", "translation"].includes(taskType)) return [];
  const checks: CheckResult[] = [];
  const words = countWords(answer);

  const limit = prompt.match(
    /\b(?:under|fewer than|less than|at most|no more than|up to|maximum of)\s+(\d{2,4})\s+words\b/i,
  );
  const range = prompt.match(/\b(\d{2,4})\s*(?:-|–|to)\s*(\d{2,4})\s+words\b/i);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])];
    const ok = words >= low * 0.9 && words <= high * 1.1;
    checks.push(
      (ok ? pass : fail)("Keeps to the length", `${words} words; you asked for ${low}–${high}.`),
    );
  } else if (limit) {
    const most = Number(limit[1]);
    checks.push(
      (words <= most * 1.1 ? pass : fail)(
        "Keeps to the length",
        `${words} words; you asked for at most ${most}.`,
      ),
    );
  }

  const bullets = prompt.match(
    /\b(?:in|as|with|into|exactly|using)\s+(?:exactly\s+)?(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s+(?:[a-z]+\s+){0,2}bullet(?:s|\s+points?)?\b/i,
  );
  if (bullets) {
    const wanted = NUMBER_WORDS[bullets[1].toLowerCase()] ?? Number(bullets[1]);
    const found = answer.match(/^(?:[-*•+]|\d+[.)])\s+\S/gm)?.length ?? 0;
    checks.push(
      (found === wanted ? pass : fail)(
        "Has the right number of bullets",
        `${found} found; you asked for ${wanted}.`,
      ),
    );
  }
  return checks;
}
