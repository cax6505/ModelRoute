import { ArrowRight } from "lucide-react";
import Link from "next/link";
import observatory from "../../public/data/observatory.json";
import { ProviderDot } from "@/components/design-system";
import { buttonClass } from "@/components/design-system/button-class";
import { CodeBlock } from "@/components/markdown";
import { ReceiptSlip, type ReceiptData } from "@/components/receipt";
import { REPO_URL, Site } from "@/components/site";
import { PROVIDER_NAMES } from "@/lib/core/types";
import { duration, plural } from "@/lib/format";
import { standings, type ObservatoryData } from "@/lib/observatory/report";
import { CATALOG, CATALOG_CHECKED_ON, PROVIDERS } from "@/lib/providers/catalog";

const evidence = (passes: number, trials: number) => ({
  passes,
  trials,
  estimate: passes / trials,
  avgLatencyMs: null,
});

/** Illustrates the receipt. The numbers are examples and labelled as such. */
const EXAMPLE: ReceiptData = {
  taskType: "code_generation",
  priority: "quality",
  reason: "Best record on code: passed 46 of 50.",
  provider: "groq",
  model: "qwen/qwen3.8-27b",
  modelName: "Qwen 3.8 27B",
  candidates: [
    { provider: "groq", model: "qwen/qwen3.8-27b", name: "Qwen 3.8 27B", score: 0.9, evidence: evidence(46, 50), remainingToday: 71 },
  ],
  attempts: [
    { provider: "gemini", model: "gemini-3.8-flash", outcome: "failed_check", latencyMs: 2100, detail: "" },
    { provider: "groq", model: "qwen/qwen3.8-27b", outcome: "answered", latencyMs: 800, detail: "" },
  ],
  verification: {
    status: "passed",
    checks: [
      { name: "Code compiles", passed: true, detail: "" },
      { name: "Your 3 tests", passed: true, detail: "" },
    ],
  },
  latencyMs: 2900,
  inputTokens: 64,
  outputTokens: 212,
};

const STEPS = [
  {
    title: "Pick",
    text: "It works out what kind of task you sent, then ranks every free model by how often it has passed that kind of task, skipping any that are out of allowance.",
  },
  {
    title: "Check",
    text: "Code is compiled and run against your tests in a sandbox. JSON is validated against your schema. If nothing can be checked, the receipt says so instead of guessing.",
  },
  {
    title: "Try again",
    text: "If a check fails, a provider is down or a limit is hit, the next model takes over. The receipt lists every attempt.",
  },
];

const CODE = `from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key="local",
)

answer = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "What is DNS?"}],
)`;

const INSTALL = `git clone ${REPO_URL}.git
cd ModelRoute
npm install
npm run local`;

export default function HomePage() {
  const leaders = standings(observatory as ObservatoryData)
    .filter((standing) => standing.ranked)
    .slice(0, 5);
  return (
    <Site>
      <section className="mx-auto grid max-w-[1200px] items-center gap-x-16 gap-y-12 px-4 pt-10 sm:px-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:pt-16">
        <div>
          <h1 className="max-w-[13ch] text-[44px] leading-[1.02] font-semibold sm:text-[68px]">
            Free AI models, with receipts.
          </h1>
          <p className="mt-6 max-w-[52ch] text-lg leading-relaxed text-ink-muted">
            ModelRoute gives you one OpenAI-compatible endpoint for {CATALOG.length} free models. It checks answers
            where they can be checked, and learns which model is best at your work.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/dashboard" className={buttonClass("primary", "lg")}>
              Open the playground
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <a href="#install" className={buttonClass("secondary", "lg")}>
              Run it yourself
            </a>
          </div>
        </div>
        <ReceiptSlip data={EXAMPLE} heading="Example receipt" className="rise mx-auto w-full max-w-[380px] lg:rotate-[1.5deg]" />
      </section>

      <section className="mx-auto mt-28 max-w-[1200px] px-4 sm:px-8">
        <h2 className="text-[28px] leading-tight font-semibold sm:text-[40px]">What happens to a prompt</h2>
        <ol className="mt-8 grid gap-x-10 gap-y-8 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <li key={step.title} className="border-t-2 border-ink pt-4">
              <h3 className="text-xl font-semibold">
                {index + 1}. {step.title}
              </h3>
              <p className="mt-2 max-w-prose text-[15px] leading-relaxed text-ink-muted">{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="snow-top snow-foot snow-wide mt-28 bg-night text-paper">
        <div className="mx-auto grid max-w-[1200px] items-center gap-x-16 gap-y-10 px-4 py-16 sm:px-8 lg:grid-cols-2 lg:py-20">
          <div>
            <h2 className="text-[28px] leading-tight font-semibold sm:text-[40px]">
              Your unused allowance works the night shift
            </h2>
            <p className="mt-5 max-w-[56ch] text-[15px] leading-relaxed opacity-80">
              Free limits reset daily, used or not. If you switch it on, Night Shift spends what is left re-running
              your own prompts on other free models and scoring the results. By morning, routing knows a little more
              about which model suits you.
            </p>
            <p className="mt-4 max-w-[56ch] text-[15px] leading-relaxed opacity-80">
              It is off until you turn it on, and saved prompts stay in your own database.
            </p>
          </div>
          <NightBar />
        </div>
      </section>

      <section className="mx-auto mt-28 max-w-[1200px] px-4 sm:px-8">
        <div className="max-w-2xl">
          <h2 className="text-[28px] leading-tight font-semibold sm:text-[40px]">Every model it can use is free</h2>
          <p className="mt-4 text-[15px] leading-relaxed text-ink-muted">
            A model that is not on this list is refused before a request is sent. The list was last checked
            against each provider on {CATALOG_CHECKED_ON}.
          </p>
        </div>
        <ul className="mt-8 divide-y divide-line border-y border-line">
          {[...PROVIDER_NAMES]
            .sort((a, b) => PROVIDERS[a].env.length - PROVIDERS[b].env.length)
            .map((name) => {
              const provider = PROVIDERS[name];
              const models = CATALOG.filter((model) => model.provider === name);
              return (
                <li key={name} className="grid gap-x-8 items-baseline gap-y-1 py-5 md:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)]">
                  <h3 className="flex items-center gap-2.5 text-base font-semibold">
                    <ProviderDot provider={name} className="size-2.5" />
                    {provider.label}
                  </h3>
                  <p className="text-ink-muted">{models.map((model) => model.name).join(", ")}</p>
                  <p className="text-ink-muted">{provider.note}</p>
                </li>
              );
            })}
        </ul>
      </section>

      {leaders.length > 0 && (
        <section className="mx-auto mt-28 max-w-[1200px] px-4 sm:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h2 className="text-[28px] leading-tight font-semibold sm:text-[40px]">Which free model is good today?</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-ink-muted">
                Providers change free models without notice. The observatory gives them all the same test and
                publishes the results.
              </p>
            </div>
            <Link href="/observatory" className={buttonClass("secondary")}>
              See all results
            </Link>
          </div>
          <ol className="mt-8 divide-y divide-line border-y border-line">
            {leaders.map(({ result, passed, answered }) => (
              <li key={`${result.provider}/${result.model}`} className="flex items-center gap-4 py-3.5">
                <ProviderDot provider={result.provider} />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{result.name}</span>{" "}
                  <span className="text-ink-faint">on {PROVIDERS[result.provider].label}</span>
                </span>
                <span className="whitespace-nowrap">
                  {passed} of {plural(answered, "test")}
                </span>
                <span className="w-16 text-right font-mono text-xs text-ink-faint">{duration(result.medianMs)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section id="install" className="mx-auto mt-28 max-w-[1200px] scroll-mt-8 px-4 sm:px-8">
        <h2 className="text-[28px] leading-tight font-semibold sm:text-[40px]">Run it on your own machine</h2>
        <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-ink-muted">
          You need Node 22.13 or newer. There is no database to set up and no account to make: it starts with
          one model that works without a key, and you add more with free keys from the dashboard.
        </p>
        <div className="mt-8 grid items-start gap-6 lg:grid-cols-2">
          <div className="snow-top snow-foot min-w-0">
            <CodeBlock code={INSTALL} language="Terminal" />
          </div>
          <div className="snow-top snow-foot min-w-0">
            <CodeBlock code={CODE} language="Python" />
          </div>
        </div>
      </section>
    </Site>
  );
}

/** One day of one allowance: an illustration, not measured data. */
function NightBar() {
  const parts = [
    { share: 34, label: "You, during the day", look: "bg-paper" },
    { share: 46, label: "Night Shift, before the reset", look: "bg-signal" },
    { share: 20, label: "Kept in reserve for you", look: "bg-paper/25" },
  ];
  return (
    <figure>
      <div aria-hidden="true" className="flex h-14 gap-0.5 overflow-hidden rounded-md">
        {parts.map((part) => (
          <span key={part.label} className={part.look} style={{ width: `${part.share}%` }} />
        ))}
      </div>
      <figcaption className="mt-5">
        <ul className="space-y-2">
          {parts.map((part) => (
            <li key={part.label} className="flex items-center gap-3">
              <span aria-hidden="true" className={`size-3 rounded-[3px] ${part.look}`} />
              <span className="flex-1">{part.label}</span>
              <span className="font-mono text-[13px] opacity-80">{part.share}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-[13px] opacity-70">An example day with an allowance of 100 requests.</p>
      </figcaption>
    </figure>
  );
}
