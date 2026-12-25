/**
 * The observatory's fixed test set. Every test has one definite right answer,
 * checked by code, so scores can be compared from one day to the next.
 * Changing a test breaks that comparison: raise SET_VERSION when you do.
 */

import { parseJsonAnswer, verifyAnswer } from "@/lib/core/verify";
import type { TaskType } from "@/lib/core/types";

export const SET_VERSION = 1;

export interface ObservatoryTest {
  id: string;
  title: string;
  group: "Code" | "Reasoning" | "Data" | "Instructions";
  prompt: string;
  check: (answer: string) => Promise<boolean> | boolean;
}

const runs = (tests: string, taskType: TaskType = "code_generation") => async (answer: string) =>
  (
    await verifyAnswer({
      spec: { mode: "auto", tests },
      taskType,
      prompt: "",
      answer,
      finishReason: "stop",
    })
  ).status === "passed";

/** The last "Answer:" line, without Markdown or punctuation around it. */
export function finalAnswer(answer: string): string {
  const matches = [...answer.replace(/[*_`$\\]/g, "").matchAll(/answer\s*:\s*(.+)/gi)];
  return (matches.at(-1)?.[1] ?? "").trim().replace(/[.!\s]+$/, "").toLowerCase();
}

const sameJson = (expected: unknown) => (answer: string) =>
  JSON.stringify(sortKeys(parseJsonAnswer(answer))) === JSON.stringify(sortKeys(expected));

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}

const FINISH = "Finish with one line in the form 'Answer: …'.";

export const TESTS: ObservatoryTest[] = [
  {
    id: "code-ranges",
    title: "Compress a list of numbers into ranges",
    group: "Code",
    prompt:
      'Write a JavaScript function compressRanges(numbers) that takes integers in any order, possibly with duplicates, and returns a string of ascending ranges, for example [1,2,3,5,7,8] becomes "1-3,5,7-8". An empty array returns "". Reply with one code block.',
    check: runs(
      'assert(compressRanges([1,2,3,5,7,8]) === "1-3,5,7-8"); assert(compressRanges([]) === ""); assert(compressRanges([10,9,2,2,3]) === "2-3,9-10"); assert(compressRanges([4]) === "4");',
    ),
  },
  {
    id: "code-duration",
    title: "Parse a duration and reject bad input",
    group: "Code",
    prompt:
      'Write a JavaScript function parseDuration(text) that turns strings such as "1h 30m 5s", "45m" or "2h5s" into a number of seconds. Units always appear in the order h, m, s and each at most once. Return null for anything else, including an empty string. Reply with one code block.',
    check: runs(
      'assert(parseDuration("1h 30m 5s") === 5405); assert(parseDuration("45m") === 2700); assert(parseDuration("2h5s") === 7205); assert(parseDuration("") === null); assert(parseDuration("5x") === null); assert(parseDuration("5m 1h") === null);',
    ),
  },
  {
    id: "code-fix",
    title: "Find and fix a bug",
    group: "Code",
    prompt:
      "This JavaScript function should return the index of the first element that is greater than or equal to target in a sorted array, or the array length if there is none. It has a bug. Reply with one code block holding the whole corrected function.\n\nfunction lowerBound(items, target) {\n  let low = 0;\n  let high = items.length - 1;\n  while (low < high) {\n    const middle = (low + high) >> 1;\n    if (items[middle] <= target) low = middle + 1;\n    else high = middle;\n  }\n  return low;\n}",
    check: runs(
      "assert(lowerBound([1,3,3,5], 3) === 1); assert(lowerBound([1,3,5], 6) === 3); assert(lowerBound([], 1) === 0); assert(lowerBound([2,4], 1) === 0); assert(lowerBound([1,3,5], 4) === 2);",
    ),
  },
  {
    id: "reason-packs",
    title: "Find the cheapest combination",
    group: "Reasoning",
    prompt: `Pens come in packs of 6 for 4 euros or packs of 10 for 6 euros. What is the lowest price in euros for exactly 52 pens? ${FINISH}`,
    check: (answer) => /^(€\s*)?32(\.00)?(\s*(euros?|€))?$/.test(finalAnswer(answer)),
  },
  {
    id: "reason-date",
    title: "Work out a weekday",
    group: "Reasoning",
    prompt: `14 March 2025 is a Friday. What day of the week is 1 June 2025? ${FINISH}`,
    check: (answer) => finalAnswer(answer) === "sunday",
  },
  {
    id: "reason-queue",
    title: "Solve an ordering puzzle",
    group: "Reasoning",
    prompt: `Five people stand in a queue. Dana is immediately behind Eli. Hana is immediately behind Fay. Fay is somewhere ahead of Eli. Gus is last. Who is third from the front? ${FINISH}`,
    check: (answer) => finalAnswer(answer) === "eli",
  },
  {
    id: "data-invoice",
    title: "Turn a note into JSON",
    group: "Data",
    prompt:
      'Return only JSON with the keys "customer" (string), "date" (YYYY-MM-DD), "total" (number) and "paid" (boolean) for this note: "Sent Lindqvist & Sons their March invoice on the 4th, 2026. Comes to 1.280,50 euros with the German decimal style. Still waiting for the money."',
    check: sameJson({ customer: "Lindqvist & Sons", date: "2026-03-04", total: 1280.5, paid: false }),
  },
  {
    id: "data-group",
    title: "Group rows and add them up",
    group: "Data",
    prompt:
      "Return only a JSON object that maps each city to the sum of its amounts, leaving out rows marked void.\n\ncity,amount,status\nOslo,40,ok\nLima,15,ok\nOslo,8,void\nLima,22,ok\nOslo,11,ok\nPune,9,void\nPune,31,ok",
    check: sameJson({ Oslo: 51, Lima: 37, Pune: 31 }),
  },
  {
    id: "follow-lines",
    title: "Follow a strict format",
    group: "Instructions",
    prompt:
      "Reply with exactly these words sorted alphabetically, in capitals, one per line, with nothing before or after them: pear, fig, plum, apple, lime.",
    check: (answer) => answer.trim().split(/\s*\n\s*/).join("|") === "APPLE|FIG|LIME|PEAR|PLUM",
  },
  {
    id: "follow-exclude",
    title: "Respect several limits at once",
    group: "Instructions",
    prompt:
      "Describe rain in exactly two sentences. Use between 12 and 30 words in total and do not use the words water, wet or drop, in any form.",
    check: (answer) => {
      const text = answer.trim();
      const words = text.split(/\s+/).filter((word) => /\w/.test(word)).length;
      const sentences = text.split(/[.!?]+(?=\s|$)/).filter((part) => /\w/.test(part)).length;
      return sentences === 2 && words >= 12 && words <= 30 && !/water|\bwet|drop/i.test(text);
    },
  },
];
