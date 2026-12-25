"use client";

import { KeyRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { VisibleKey } from "@/app/api/keys/route";
import {
  Button,
  Card,
  Chip,
  ConfirmButton,
  CopyButton,
  EmptyState,
  Field,
  LoadError,
  LoadingCards,
  Notice,
  Page,
  SegmentedControl,
  td,
  th,
} from "@/components/design-system";
import { CodeBlock } from "@/components/markdown";
import { api, errorText, useApi, useBrowserValue } from "@/lib/client";
import { clock, relative } from "@/lib/format";
import { cn } from "@/lib/utils";

export default function KeysPage() {
  const { data, error, reload } = useApi<{ keys: VisibleKey[] }>("/api/keys");
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("60");
  const [fresh, setFresh] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<{ rawKey: string }>("/api/keys", {
        body: { name, rateLimitRpm: Number(limit) },
      });
      setFresh(result.rawKey);
      setName("");
      await reload();
    } catch (failure) {
      setProblem(errorText(failure));
    }
    setBusy(false);
  };
  const revoke = async (id: string) => {
    setProblem(null);
    try {
      await api(`/api/keys?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await reload();
    } catch (failure) {
      setProblem(errorText(failure));
    }
  };

  return (
    <Page
      title="API keys"
      description="Point any OpenAI client at ModelRoute. Keys can send prompts but cannot open this dashboard."
    >
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card title="Create a key">
            <form onSubmit={create} className="grid items-start gap-4 sm:grid-cols-[minmax(0,1fr)_150px_auto]">
              <Field label="Name">
                {(props) => (
                  <input
                    {...props}
                    required
                    maxLength={100}
                    placeholder="What will use it?"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className="field h-10"
                  />
                )}
              </Field>
              <Field label="Requests a minute">
                {(props) => (
                  <input
                    {...props}
                    type="number"
                    required
                    min={1}
                    max={1000}
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                    className="field h-10"
                  />
                )}
              </Field>
              <Button type="submit" busy={busy} className="sm:mt-[26px]">
                Create key
              </Button>
            </form>
            {fresh && (
              <div role="status" className="rise mt-5 rounded-md bg-ok-soft p-4">
                <p className="font-medium">Copy this key now. It is not shown again.</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <code className="min-w-0 font-mono text-[13px] break-all">{fresh}</code>
                  <CopyButton text={fresh} label="Copy key" />
                </div>
              </div>
            )}
            {problem && (
              <div className="mt-5">
                <Notice tone="bad">{problem}</Notice>
              </div>
            )}
          </Card>
          {error && <LoadError message={error} retry={reload} />}
          {!data && !error && <LoadingCards count={1} />}
          {data && (
            <Card flush title="Your keys" className="overflow-hidden">
              {data.keys.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px]">
                    <thead className="border-y border-line">
                      <tr>
                        <th scope="col" className={th}>Name</th>
                        <th scope="col" className={th}>Limit</th>
                        <th scope="col" className={th}>Last used</th>
                        <th scope="col" className={th}>
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.keys.map((key) => (
                        <tr key={key.id} className={cn(key.revoked && "text-ink-faint")}>
                          <td className={td}>
                            <p className="font-medium break-words">{key.name}</p>
                            <p className="font-mono text-xs text-ink-faint">{key.keyPrefix}…</p>
                          </td>
                          <td className={cn(td, "whitespace-nowrap")}>{key.rateLimitRpm} a minute</td>
                          <td className={cn(td, "whitespace-nowrap")} title={key.lastUsedAt ? clock(key.lastUsedAt) : undefined}>
                            {key.lastUsedAt ? relative(key.lastUsedAt) : "Never"}
                          </td>
                          <td className={cn(td, "text-right")}>
                            {key.revoked ? (
                              <Chip>Revoked</Chip>
                            ) : (
                              <ConfirmButton
                                variant="ghost"
                                size="sm"
                                title={`Revoke ${key.name}?`}
                                body="Anything using this key stops working straight away. This cannot be undone."
                                confirm="Revoke key"
                                onConfirm={() => revoke(key.id)}
                              >
                                Revoke
                              </ConfirmButton>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="No keys yet" icon={<KeyRound aria-hidden="true" className="size-6" />}>
                  Create one above to call ModelRoute from your own code.
                </EmptyState>
              )}
            </Card>
          )}
        </div>
        <QuickStart apiKey={fresh ?? "YOUR_KEY"} />
      </div>
    </Page>
  );
}

const LANGUAGES = [
  { value: "python", label: "Python" },
  { value: "javascript", label: "JavaScript" },
  { value: "curl", label: "curl" },
] as const;

function QuickStart({ apiKey }: { apiKey: string }) {
  const [language, setLanguage] = useState<(typeof LANGUAGES)[number]["value"]>("python");
  const origin = useBrowserValue(() => window.location.origin, "");
  const base = `${origin}/v1`;
  const code = {
    python: `from openai import OpenAI

client = OpenAI(
    base_url="${base}",
    api_key="${apiKey}",
)

answer = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "What is DNS?"}],
)
print(answer.choices[0].message.content)`,
    javascript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${base}",
  apiKey: "${apiKey}",
});

const answer = await client.chat.completions.create({
  model: "auto",
  messages: [{ role: "user", content: "What is DNS?" }],
});
console.log(answer.choices[0].message.content);`,
    curl: `curl ${base}/chat/completions \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [{"role": "user", "content": "What is DNS?"}]
  }'`,
  }[language];
  return (
    <Card title="Use it in your code" description="Everything that speaks the OpenAI chat format works, including streaming and tool calls.">
      <div className="space-y-4">
        <SegmentedControl label="Language" options={LANGUAGES} value={language} onChange={setLanguage} />
        <CodeBlock code={code} language={language} />
        <dl className="space-y-3 text-[13px]">
          {[
            ["auto", "Best answer, based on evidence"],
            ["auto:fast", "Lowest response time"],
            ["auto:cheap", "Most plentiful free allowance first"],
            ["groq/openai/gpt-oss-120b", "One model you name yourself"],
          ].map(([model, meaning]) => (
            <div key={model} className="flex flex-wrap justify-between gap-x-6">
              <dt className="font-mono text-xs leading-5">{model}</dt>
              <dd className="text-ink-muted">{meaning}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
}
