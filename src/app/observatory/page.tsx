import type { Metadata } from "next";
import observatory from "../../../public/data/observatory.json";
import { Chip, ProviderDot } from "@/components/design-system";
import { REPO_URL, Site } from "@/components/site";
import { duration, plural } from "@/lib/format";
import { standings, type ObservatoryData, type Standing } from "@/lib/observatory/report";
import { TESTS } from "@/lib/observatory/tests";
import { PROVIDERS } from "@/lib/providers/catalog";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Free model observatory",
  description: "The same fixed test for every free AI model: how many tests each passes, how fast it is, and when it changes.",
};

const GROUPS = [...new Set(TESTS.map((test) => test.group))];
// The page is built on a server, so dates are always written the same way.
const day = (time: number) =>
  new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export default function ObservatoryPage() {
  const data = observatory as ObservatoryData;
  const all = standings(data);
  const ranked = all.filter((standing) => standing.ranked);
  const partial = all.filter((standing) => !standing.ranked);
  const drifted = ranked.filter((standing) => standing.drift !== null);
  const latest = data.runs.at(-1);
  return (
    <Site>
      <div className="mx-auto max-w-[1200px] px-4 pt-8 sm:px-8 lg:pt-12">
        <h1 className="text-[40px] leading-[1.05] font-semibold sm:text-[56px]">Free model observatory</h1>
        <p className="mt-5 max-w-[62ch] text-lg leading-relaxed text-ink-muted">
          Providers swap, shrink and slow down free models without saying so. Every free model here gets the same{" "}
          {TESTS.length} prompts, marked by code, not by another model.
        </p>
        {latest && (
          <p className="mt-4 text-[13px] text-ink-faint">
            Last run {day(latest.startedAt)}. {plural(data.runs.length, "run")} so far.
          </p>
        )}

        {drifted.length > 0 && (
          <section className="mt-10 rounded-lg border border-line bg-warn-soft p-5">
            <h2 className="text-base font-semibold">Changed recently</h2>
            <ul className="mt-2 space-y-1">
              {drifted.map(({ result, drift }) => (
                <li key={`${result.provider}/${result.model}`}>
                  {result.name} on {PROVIDERS[result.provider].label} is {Math.abs(Math.round(drift! * 100))} points{" "}
                  {drift! < 0 ? "below" : "above"} its usual score.
                </li>
              ))}
            </ul>
          </section>
        )}

        {ranked.length ? (
          <div className="snow-top snow-foot mt-10">
            <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-rest" tabIndex={0} role="region" aria-label="Results">
              <table className="w-full min-w-[820px]">
                <thead className="border-b border-line text-left text-xs text-ink-faint">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-medium">Model</th>
                    <th scope="col" className="px-3 py-3 font-medium">Passed</th>
                    {GROUPS.map((group) => (
                      <th key={group} scope="col" className="px-3 py-3 text-center font-medium">{group}</th>
                    ))}
                    <th scope="col" className="px-3 py-3 text-right font-medium">Typical time</th>
                    <th scope="col" className="px-5 py-3 font-medium">Past runs</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {ranked.map((standing) => (
                    <Row key={`${standing.result.provider}/${standing.result.model}`} standing={standing} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="mt-10 rounded-lg border border-dashed border-line-strong px-6 py-14 text-center text-ink-muted">
            No results yet. The first run appears here once the daily job has finished.
          </p>
        )}
        {partial.length > 0 && (
          <p className="mt-4 text-[13px] text-ink-faint">
            Not ranked, because the provider answered too few prompts:{" "}
            {partial.map(({ result, answered }) => `${result.name} on ${PROVIDERS[result.provider].label} (${answered} of ${TESTS.length})`).join(", ")}.
          </p>
        )}

        <section className="mt-20 grid gap-x-16 gap-y-10 lg:grid-cols-2">
          <div>
            <h2 className="text-[28px] leading-tight font-semibold">The tests</h2>
            <ul className="mt-5 divide-y divide-line border-y border-line">
              {TESTS.map((test) => (
                <li key={test.id}>
                  <details className="group py-3">
                    <summary className="flex items-baseline justify-between gap-4">
                      <span className="font-medium">{test.title}</span>
                      <span className="text-[13px] text-ink-faint">{test.group}</span>
                    </summary>
                    <p className="mt-2 rounded-md bg-sunken p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
                      {test.prompt}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-4 text-[15px] leading-relaxed text-ink-muted">
            <h2 className="text-[28px] leading-tight font-semibold text-ink">How to read this</h2>
            <p>
              Ten prompts is a small test. One or two points between models means little, and a model that is
              strong here may still be wrong for your work. The test is best at showing when a model suddenly
              gets worse.
            </p>
            <p>
              Code answers are run in a sandbox. The others are compared with one right answer. Prompts a provider
              never answered are left out of the score, not counted as wrong.
            </p>
            <p>
              Time is the median wait for a full answer from where the test ran. A change is flagged when a
              model lands 20 points or more from the median of its last seven runs.
            </p>
            <p>
              <a href={`${REPO_URL}/tree/main/src/lib/observatory`} className="text-signal-ink underline underline-offset-2">
                Read the checks
              </a>{" "}
              or download the{" "}
              <a href="/data/observatory.json" className="text-signal-ink underline underline-offset-2">
                raw results
              </a>
              .
            </p>
          </div>
        </section>
      </div>
    </Site>
  );
}

function Row({ standing: { result, passed, answered, history, drift } }: { standing: Standing }) {
  return (
    <tr>
      <th scope="row" className="px-5 py-3.5 text-left font-normal">
        <span className="flex items-center gap-2.5">
          <ProviderDot provider={result.provider} />
          <span className="font-medium">{result.name}</span>
          {drift !== null && <Chip tone={drift < 0 ? "warn" : "ok"}>{drift < 0 ? "Got worse" : "Got better"}</Chip>}
        </span>
        <span className="block pl-[18px] text-xs text-ink-faint">{PROVIDERS[result.provider].label}</span>
      </th>
      <td className="px-3 py-3.5 font-medium whitespace-nowrap">
        {passed} of {answered}
      </td>
      {GROUPS.map((group) => {
        const outcomes = TESTS.filter((test) => test.group === group).map((test) => ({
          id: test.id,
          title: test.title,
          outcome: result.tests[test.id] ?? null,
        }));
        const right = outcomes.filter((item) => item.outcome).length;
        return (
          <td key={group} className="px-3 py-3.5">
            <span
              className="flex justify-center gap-1"
              role="img"
              aria-label={`${right} of ${outcomes.length} passed`}
            >
              {outcomes.map((item) => (
                <span
                  key={item.id}
                  title={`${item.title}: ${item.outcome === null ? "no answer" : item.outcome ? "passed" : "failed"}`}
                  className={cn(
                    "size-3 rounded-[3px]",
                    item.outcome === null
                      ? "border border-dashed border-line-strong"
                      : item.outcome
                        ? "bg-[var(--scale)]"
                        : "border-2 border-bad",
                  )}
                />
              ))}
            </span>
          </td>
        );
      })}
      <td className="px-3 py-3.5 text-right font-mono text-xs whitespace-nowrap">{duration(result.medianMs)}</td>
      <td className="px-5 py-3.5">
        <History points={history} />
      </td>
    </tr>
  );
}

function History({ points }: { points: Standing["history"] }) {
  return (
    <span
      role="img"
      aria-label={`Scores, oldest first: ${points.map((point) => (point.rate === null ? "none" : `${Math.round(point.rate * 100)}%`)).join(", ")}`}
      className="flex h-6 items-end gap-0.5"
    >
      {points.map((point) => (
        <span
          key={point.at}
          title={`${day(point.at)}: ${point.rate === null ? "not measured" : `${Math.round(point.rate * 100)}%`}`}
          className={cn("w-1.5 rounded-t-[2px]", point.rate === null ? "h-px bg-line-strong" : "bg-ink-faint")}
          style={point.rate === null ? undefined : { height: `${Math.max(8, point.rate * 100)}%` }}
        />
      ))}
    </span>
  );
}
