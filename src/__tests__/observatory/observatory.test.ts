import { describe, expect, it } from "vitest";
import { standings, type ObservatoryData } from "@/lib/observatory/report";
import { finalAnswer, TESTS } from "@/lib/observatory/tests";

const js = (code: string) => `Here you go:\n\n\`\`\`js\n${code}\n\`\`\``;

/** For every test, an answer that must pass and one that must not. */
const ANSWERS: Record<string, [good: string, bad: string]> = {
  "code-ranges": [
    js(`function compressRanges(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    out.push(start === sorted[i] ? String(start) : start + "-" + sorted[i]);
  }
  return out.join(",");
}`),
    js("function compressRanges(numbers) { return numbers.join(','); }"),
  ],
  "code-duration": [
    js(`function parseDuration(text) {
  const m = /^(?:(\\d+)h)?\\s*(?:(\\d+)m)?\\s*(?:(\\d+)s)?$/.exec(text.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}`),
    js("function parseDuration(text) { return parseInt(text) * 60; }"),
  ],
  "code-fix": [
    js(`function lowerBound(items, target) {
  let low = 0, high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (items[middle] < target) low = middle + 1;
    else high = middle;
  }
  return low;
}`),
    js("function lowerBound(items, target) { return items.indexOf(target); }"),
  ],
  "reason-packs": ["4 packs of 10 and 2 of 6.\n\n**Answer: 32 euros**", "Answer: 34"],
  "reason-date": ["Answer: Sunday.", "Answer: Saturday"],
  "reason-queue": ["Fay, Hana, Eli, Dana, Gus\nAnswer: Eli", "Answer: Hana"],
  "data-invoice": [
    '```json\n{"date":"2026-03-04","customer":"Lindqvist & Sons","total":1280.50,"paid":false}\n```',
    '{"customer":"Lindqvist & Sons","date":"2026-03-04","total":"1.280,50","paid":false}',
  ],
  "data-group": ['{"Oslo":51,"Lima":37,"Pune":31}', '{"Oslo":59,"Lima":37,"Pune":40}'],
  "follow-lines": ["APPLE\nFIG\nLIME\nPEAR\nPLUM", "Sure!\nAPPLE\nFIG\nLIME\nPEAR\nPLUM"],
  "follow-exclude": [
    "Grey clouds gather and the street begins to shine. Soft tapping fills every roof until evening.",
    "Rain is water that falls in drops from the clouds above us. It makes everything wet.",
  ],
};

describe("observatory tests", () => {
  it.each(TESTS)("$id accepts a right answer and rejects a wrong one", async ({ id, check }) => {
    const [good, bad] = ANSWERS[id];
    expect(await check(good)).toBe(true);
    expect(await check(bad)).toBe(false);
  });

  it("reads the last answer line", () => {
    expect(finalAnswer("Answer: 1\nWait.\n**Answer:** 2.")).toBe("2");
    expect(finalAnswer("no final line")).toBe("");
  });
});

describe("standings", () => {
  const run = (day: number, passed: number, answered = 10, setVersion = 1) => ({
    setVersion,
    startedAt: day,
    finishedAt: day,
    results: [
      {
        provider: "groq" as const,
        model: "m",
        name: "M",
        medianMs: 100,
        tests: Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [`t${i}`, i < passed ? true : i < answered ? false : null]),
        ),
      },
    ],
  });
  const first = (data: ObservatoryData) => standings(data)[0];

  it("is empty without runs", () => expect(standings({ runs: [] })).toEqual([]));

  it("reports drift only for a large change against several earlier runs", () => {
    expect(first({ runs: [run(1, 9), run(2, 5)] }).drift).toBeNull();
    expect(first({ runs: [run(1, 9), run(2, 9), run(3, 9), run(4, 8)] }).drift).toBeNull();
    expect(first({ runs: [run(1, 9), run(2, 9), run(3, 9), run(4, 6)] }).drift).toBeCloseTo(-0.3);
  });

  it("does not rank a model that barely answered or compare across test sets", () => {
    expect(first({ runs: [run(1, 3, 3)] }).ranked).toBe(false);
    expect(first({ runs: [run(1, 9, 10, 1), run(2, 9, 10, 2)] }).history).toHaveLength(1);
  });
});
