"use client";

import { ExternalLink } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ModelsOverview } from "@/app/api/models/route";
import {
  Button,
  Card,
  Chip,
  ConfirmButton,
  Field,
  LoadError,
  LoadingCards,
  Meter,
  Notice,
  Page,
  ProviderDot,
  Stat,
  type Tone,
} from "@/components/design-system";
import { useWorkspace } from "@/components/workspace";
import { api, errorText } from "@/lib/client";
import { compact, count, plural, relative } from "@/lib/format";

type Provider = ModelsOverview["providers"][number];
type Model = Provider["models"][number];

export default function ModelsPage() {
  const { overview, error, reload } = useWorkspace();
  const on = overview?.providers.filter((provider) => provider.configured) ?? [];
  const off = overview?.providers.filter((provider) => !provider.configured) ?? [];
  const ready = on.flatMap((provider) => provider.models).filter((model) => !model.quota.blocked);

  return (
    <Page
      title="Models"
      description="Every model here is free. ModelRoute refuses to call any model that is not on the free list."
      action={
        <Button variant="secondary" onClick={() => void reload()}>
          Refresh
        </Button>
      }
    >
      <div className="space-y-6">
        {error && <LoadError message={error} retry={reload} />}
        {!overview && !error && <LoadingCards />}
        {overview && (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <Stat label="Models ready now" value={ready.length} note={`from ${plural(on.length, "provider")}`} />
              <Stat
                label="Requests left today"
                value={compact(requestsLeft(on))}
                note="counting only models with a known daily limit"
              />
              <Stat label="Cost so far" value="$0.00" note={`free list checked ${overview.checkedOn}`} />
            </div>
            {overview.retired.length > 0 && (
              <Notice tone="neutral" title="Some models have been retired">
                Their providers no longer serve them, so they are skipped: {overview.retired.join(", ")}.
              </Notice>
            )}
            {on.map((provider) => (
              <ProviderCard key={provider.name} provider={provider} canSave={overview.canSaveKeys} />
            ))}
            {off.length > 0 && (
              <section className="space-y-4 pt-4">
                <div>
                  <h2 className="text-xl font-semibold">Add more free models</h2>
                  <p className="mt-1 text-ink-muted">
                    Each key adds its own free allowance, so requests keep working when another runs out.
                  </p>
                </div>
                <div className="grid items-start gap-4 lg:grid-cols-2">
                  {off.map((provider) => (
                    <SetupCard key={provider.name} provider={provider} canSave={overview.canSaveKeys} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </Page>
  );
}

/** Pooled providers share one allowance, so it is counted once. */
function requestsLeft(providers: Provider[]): number {
  return providers.reduce((sum, provider) => {
    const left = provider.models.map((model) => model.quota.remainingToday ?? 0);
    return sum + (provider.pooled ? Math.max(0, ...left) : left.reduce((a, b) => a + b, 0));
  }, 0);
}

const STATUS: Record<Provider["status"], { tone: Tone; text: string }> = {
  ready: { tone: "ok", text: "Ready" },
  blocked: { tone: "warn", text: "Paused" },
  down: { tone: "bad", text: "Failing" },
  off: { tone: "neutral", text: "No key" },
};

function ProviderCard({ provider, canSave }: { provider: Provider; canSave: boolean }) {
  const { setOverview } = useWorkspace();
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const status = STATUS[provider.status];
  const remove = async () => {
    try {
      setOverview(await api("/api/models", { method: "PUT", body: { provider: provider.name, values: null } }));
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Card
      flush
      title={
        <span className="flex flex-wrap items-center gap-2.5">
          <ProviderDot provider={provider.name} className="size-2.5" />
          {provider.label}
          <Chip tone={status.tone}>{status.text}</Chip>
        </span>
      }
      description={
        <>
          {provider.note} {provider.dataNote}{" "}
          <a
            href={provider.limitsUrl}
            target="_blank"
            rel="noreferrer"
            className="whitespace-nowrap underline underline-offset-2 hover:text-ink"
          >
            See its limits
          </a>
        </>
      }
      action={
        provider.source === "saved" && canSave ? (
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => setReplacing(!replacing)}>
              {replacing ? "Cancel" : "Replace key"}
            </Button>
            <ConfirmButton
              variant="ghost"
              size="sm"
              title={`Remove the ${provider.label} key?`}
              body="Its models stop being used straight away. You can add the key again later."
              confirm="Remove key"
              onConfirm={remove}
            >
              Remove key
            </ConfirmButton>
          </div>
        ) : provider.source === "environment" ? (
          <Chip>Key set on the server</Chip>
        ) : undefined
      }
    >
      <div className="space-y-3 px-5 empty:hidden">
        {error && <Notice tone="bad">{error}</Notice>}
        {provider.statusDetail && (
          <Notice tone={provider.status === "down" ? "bad" : "warn"}>
            {provider.statusDetail}
            {provider.statusUntil ? `. Trying again ${relative(provider.statusUntil)}.` : ""}
          </Notice>
        )}
        {replacing && <KeyForm provider={provider} onSaved={() => setReplacing(false)} />}
      </div>
      <ul className="mt-2 divide-y divide-line border-t border-line">
        {provider.models.map((model) => (
          <ModelRow key={model.id} model={model} />
        ))}
        {!provider.models.length && (
          <li className="px-5 py-4 text-ink-muted">This provider is not serving any free model right now.</li>
        )}
      </ul>
    </Card>
  );
}

function ModelRow({ model }: { model: Model }) {
  const { quota } = model;
  return (
    <li className="grid items-center gap-x-6 gap-y-2 px-5 py-3 sm:grid-cols-[minmax(0,1fr)_260px]">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {model.name}
          {model.discovered && <Chip tone="signal">New</Chip>}
        </p>
        <p className="font-mono text-xs break-all text-ink-faint">{model.id}</p>
      </div>
      <div className="text-xs">
        {quota.blocked ? (
          <p className="text-warn">
            {quota.blocked.reason}
            {quota.blocked.until ? `, back ${relative(quota.blocked.until)}` : ""}
          </p>
        ) : quota.headroom !== null ? (
          <>
            <Meter value={quota.headroom} label={`${model.name}: allowance left today`} />
            <p className="mt-1.5 flex justify-between gap-3 text-ink-muted">
              <span>
                {quota.remainingToday !== null && quota.limitToday !== null
                  ? `${count(quota.remainingToday)} of ${count(quota.limitToday)} left`
                  : `${Math.round(quota.headroom * 100)}% left`}
              </span>
              <span className="text-ink-faint">
                {quota.resetsAt ? `resets ${relative(quota.resetsAt)}` : "refills through the day"}
              </span>
            </p>
          </>
        ) : (
          <p className="text-ink-muted">
            {quota.minuteLimit
              ? `${plural(quota.minuteLimit, "request")} a minute, no daily limit`
              : "No published limit"}
            {quota.usedToday > 0 && `, ${count(quota.usedToday)} used today`}
          </p>
        )}
      </div>
    </li>
  );
}

function SetupCard({ provider, canSave }: { provider: Provider; canSave: boolean }) {
  return (
    <Card
      title={
        <span className="flex items-center gap-2.5">
          <ProviderDot provider={provider.name} className="size-2.5" />
          {provider.label}
        </span>
      }
      description={`${provider.note} ${provider.dataNote}`}
    >
      {canSave ? (
        <KeyForm provider={provider} />
      ) : (
        <p className="text-[13px] text-ink-muted">
          Set <code className="font-mono text-ink">{provider.env.join(" and ")}</code> on this server, then
          restart it.{" "}
          <KeyLink provider={provider} />
        </p>
      )}
    </Card>
  );
}

function KeyLink({ provider }: { provider: Provider }) {
  if (!provider.keyUrl) return null;
  return (
    <a
      href={provider.keyUrl}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-signal-ink underline-offset-2 hover:underline"
    >
      Get a free key
      <ExternalLink aria-hidden="true" className="size-3" />
    </a>
  );
}

const FIELD_LABELS: Record<string, string> = {
  CLOUDFLARE_ACCOUNT_ID: "Account ID",
  CLOUDFLARE_API_TOKEN: "API token",
};

function KeyForm({ provider, onSaved }: { provider: Provider; onSaved?: () => void }) {
  const { setOverview } = useWorkspace();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api<ModelsOverview>("/api/models", {
        method: "PUT",
        body: { provider: provider.name, values },
      });
      setOverview(next);
      onSaved?.();
    } catch (failure) {
      setError(errorText(failure));
    }
    setBusy(false);
  };
  return (
    <form onSubmit={save} className="space-y-4">
      {provider.env.map((name, index) => (
        <Field
          key={name}
          label={FIELD_LABELS[name] ?? "API key"}
          error={index === provider.env.length - 1 ? error : null}
        >
          {(props) => (
            <input
              {...props}
              type={name.endsWith("_ID") ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              required
              value={values[name] ?? ""}
              onChange={(event) => setValues({ ...values, [name]: event.target.value })}
              className="field font-mono text-[13px]"
            />
          )}
        </Field>
      ))}
      <div className="flex items-center justify-between gap-4">
        <KeyLink provider={provider} />
        <Button type="submit" size="sm" busy={busy}>
          {busy ? "Testing key" : "Test and save"}
        </Button>
      </div>
    </form>
  );
}
