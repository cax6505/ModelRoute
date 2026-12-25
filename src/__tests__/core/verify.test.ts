import { describe, expect, it } from "vitest";
import { runInSandbox, toScript } from "@/lib/core/sandbox";
import { inventedValues, resolveSpec, verifyAnswer, type VerifyInput } from "@/lib/core/verify";

const verify = (input: Partial<VerifyInput>) =>
  verifyAnswer({
    spec: { mode: "auto" },
    taskType: "general",
    prompt: "",
    answer: "",
    finishReason: "stop",
    ...input,
  });
const js = (code: string) => "```js\n" + code + "\n```";

describe("sandbox", () => {
  it("runs code and counts assertions, including async code", async () => {
    expect(await runInSandbox("assertEqual([1, 2], [1, 2]); assert(true);")).toEqual({ ok: true, assertions: 2 });
    expect((await runInSandbox("const v = await Promise.resolve(3); assertEqual(v, 4);")).error).toMatch(/expected 4, got 3/);
  });

  it("kills code that cannot be interrupted, without blocking the server", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const startedAt = Date.now();
    const result = await runInSandbox("const a = Array.from({ length: 2e5 }, (_, i) => i % 7); while (true) a.sort();");
    clearInterval(timer);
    expect(result.ok).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(ticks).toBeGreaterThan(5);
    expect((await runInSandbox("assert(true)")).ok).toBe(true);
  });

  it("stops endless loops and memory bombs", async () => {
    expect((await runInSandbox("while (true) {}")).error).toMatch(/longer than/);
    expect((await runInSandbox("const a = []; while (true) a.push(new Array(1e5).fill(1));")).ok).toBe(false);
    expect((await runInSandbox("await new Promise(() => {});")).error).toBe("Never finished");
    // Still healthy afterwards.
    expect((await runInSandbox("assert(true)")).ok).toBe(true);
  });

  it("has no way out to the host", async () => {
    const names = ["process", "require", "fetch", "setTimeout", "XMLHttpRequest", "Deno", "Bun"];
    const code = names.map((name) => `assert(typeof ${name} === "undefined", "${name}");`).join("");
    expect(await runInSandbox(code)).toEqual({ ok: true, assertions: names.length });
    const escape = await runInSandbox('const f = assert.constructor("return this")(); assert(!f.process);');
    expect(escape.ok).toBe(true);
  });

  it("converts modules and TypeScript to scripts", () => {
    expect(toScript("export default function add(a: number, b: number): number { return a + b }", "ts")).toMatch(/^function add\(a\s*, b\s*\)/);
    expect(toScript('import x from "x";\nexport const a = 1;', "js")?.trim()).toBe("const a = 1;");
  });
});

describe("module code", () => {
  const add = "function add(a, b) { return a + b }";
  it.each([
    `${add}\nmodule.exports = {\n  add,\n};`,
    `${add}\nexports.add = add;`,
    `${add}\nexport default {\n  add,\n};`,
    `${add}\nexport default add;`,
    `${add}\nexport default async function (x) { return x }`,
    `${add}\nexport default class extends Object {}`,
    `${add}\nconst defineConfig = (x) => x;\nexport default defineConfig({\n  add,\n});`,
    `${add}\nexport { add };\nexport * from "./other";\nexport { b } from "./b";`,
    `${add}\nif (require.main === module) {\n  add(1, 2);\n}`,
  ])("runs correct code however it is exported: %#", async (code) => {
    const answer = js(code);
    expect((await verify({ taskType: "code_generation", answer })).status).toBe("passed");
    const tested = await verify({ spec: { mode: "auto", tests: "assertEqual(add(2, 3), 5)" }, answer });
    expect(tested.checks[0]).toMatchObject({ passed: true, detail: "1 assertions passed." });
  });

  it("does not pass an answer that skips the tests", async () => {
    const spec = { mode: "auto" as const, tests: "assert(false)" };
    for (const code of ["__count = 3; return;", "assert(true); return;", "var __done = true; return;"]) {
      expect((await verify({ spec, answer: js(code) })).status).toBe("failed");
    }
  });
});

describe("verifyAnswer", () => {
  it("accepts values from anywhere in the conversation", async () => {
    const input = { taskType: "extraction" as const, prompt: "Extract the total as JSON", answer: '{"total": 1280}' };
    expect((await verify({ ...input, source: "Invoice total: 1280\n\nExtract the total as JSON" })).status).toBe("passed");
    expect((await verify(input)).status).toBe("failed");
  });

  it("never claims to have checked what it cannot check", async () => {
    expect((await verify({ answer: "A thoughtful reply." })).status).toBe("unchecked");
    expect((await verify({ taskType: "code_generation", answer: "```python\nprint(1)\n```" })).status).toBe("unchecked");
  });

  it("fails empty and cut-off answers", async () => {
    expect((await verify({ answer: "  " })).status).toBe("failed");
    expect((await verify({ answer: "Half a", finishReason: "length" })).status).toBe("failed");
    expect((await verify({ answer: "Half a", finishReason: "length", callerLimitedTokens: true })).status).toBe("unchecked");
  });

  it("checks JSON against a schema", async () => {
    const spec = resolveSpec(undefined, {
      type: "json_schema",
      json_schema: { schema: { type: "object", required: ["age"], properties: { age: { type: "number" } } } },
    });
    expect((await verify({ spec, answer: '{"age": 4}' })).status).toBe("passed");
    expect((await verify({ spec, answer: '```json\n{"age": 4}\n```' })).status).toBe("passed");
    expect((await verify({ spec, answer: '{"age": "four"}' })).status).toBe("failed");
    expect((await verify({ spec, answer: "Age is 4" })).status).toBe("failed");
  });

  it("catches invented values in extractions without punishing reformatting", async () => {
    const source = 'On March 5, 2024 jo@x.com paid $1,149.50 for order #A-99 at $150k salary';
    expect(inventedValues({ date: "2024-03-05", at: "2024-03-05T00:00:00Z", email: "jo@x.com", total: 1149.5, id: "A-99", salary: 150000 }, source)).toEqual([]);
    expect(inventedValues({ email: "joe@x.com", total: 1200, date: "2023-03-05" }, source)).toEqual(["joe@x.com", "1200", "2023-03-05"]);
    const result = await verify({ taskType: "extraction", prompt: `Extract JSON: ${source}`, answer: '{"total": 999}' });
    expect(result.status).toBe("failed");
  });

  it("runs tests against generated code", async () => {
    const spec = { mode: "strict" as const, tests: "assertEqual(isPrime(7), true); assertEqual(isPrime(9), false);" };
    const good = "function isPrime(n){ for (let i=2;i*i<=n;i++) if(n%i===0) return false; return n>1 }";
    expect((await verify({ spec, answer: `Here:\n${js(good)}` })).status).toBe("passed");
    expect((await verify({ spec, answer: js("const isPrime = () => true;") })).status).toBe("failed");
    expect((await verify({ spec, answer: "```python\ndef f(): pass\n```" })).status).toBe("failed");
    expect((await verify({ spec: { mode: "auto", tests: "1 + 1" }, answer: js(good) })).checks[0].detail).toMatch(/no assertions/);
  });

  it("spots syntax errors but leaves JSX alone", async () => {
    const check = (code: string) => verify({ taskType: "code_generation", answer: js(code) });
    expect((await check("const a = 1; export { a };")).status).toBe("passed");
    expect((await check("const a = ;")).status).toBe("failed");
    expect((await check("const App = () => <Main title='x' />;")).status).toBe("unchecked");
  });

  it("checks placeholders, bullets and length", async () => {
    const translate = (answer: string) => verify({ taskType: "translation", prompt: "Translate to French: Hi {name}, see https://x.io/a.", answer });
    expect((await translate("Salut {name}, voir https://x.io/a.")).status).toBe("passed");
    expect((await translate("Salut nom")).status).toBe("failed");
    const bullets = (answer: string) => verify({ taskType: "summarization", prompt: "Summarize in 3 concise bullet points", answer });
    expect((await bullets("- a\n- b\n- c")).status).toBe("passed");
    expect((await bullets("- a\n- b")).status).toBe("failed");
    expect((await verify({ prompt: "Explain in under 10 words", answer: "word ".repeat(30) })).status).toBe("failed");
  });

  it("can be turned off", async () => {
    expect((await verify({ spec: { mode: "off", json: true }, answer: "no" })).status).toBe("unchecked");
  });
});
