import { Check, CircleDashed, X } from "lucide-react";
import type { ReactNode } from "react";
import { ProviderDot } from "@/components/design-system";
import type { OpeningReceipt, Receipt } from "@/lib/api/receipt";
import type { Attempt } from "@/lib/core/types";
import { count, duration, plural, PRIORITY_LABELS, taskLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

/** What the receipt shows; everything after the answer is optional. */
export type ReceiptData = Pick<
  OpeningReceipt,
  "taskType" | "priority" | "reason" | "provider" | "model" | "modelName" | "attempts" | "candidates"
> &
  Partial<Pick<Receipt, "id" | "verification" | "latencyMs" | "inputTokens" | "outputTokens" | "skipped">>;

const OUTCOMES: Record<Attempt["outcome"], string> = {
  answered: "Answered",
  failed_check: "Failed its check",
  rate_limited: "Out of quota",
  auth: "Key rejected",
  payment_required: "Asked for payment",
  model_missing: "No longer served",
  bad_request: "Refused the request",
  too_large: "Prompt too long",
  timeout: "Too slow",
  unavailable: "Unavailable",
  cancelled: "Cancelled",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-ink-faint">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  );
}

const Rule = () => <div aria-hidden="true" className="border-t border-dashed border-line-strong" />;

/** The printed slip that comes with every answer. */
export function ReceiptSlip({
  data,
  heading = "Routing receipt",
  className,
  children,
}: {
  data: ReceiptData;
  heading?: string;
  className?: string;
  children?: ReactNode;
}) {
  const evidence = data.candidates.find(
    (candidate) => candidate.provider === data.provider && candidate.model === data.model,
  )?.evidence;
  const checks = data.verification?.checks ?? [];
  const others = data.candidates.filter(
    (candidate) => !(candidate.provider === data.provider && candidate.model === data.model),
  );
  return (
    <div className={cn("snow-top drop-shadow-[0_8px_18px_rgba(91,66,40,0.12)]", className)}>
      <div className="receipt-slip space-y-4 rounded-t-sm bg-surface px-5 pt-5 text-[13px]">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-semibold">{heading}</h2>
          {data.id && (
            <span className="font-mono text-xs text-ink-faint">{data.id.slice(0, 8)}</span>
          )}
        </div>
        <Rule />
        <div>
          <p className="flex items-center gap-2 text-base font-medium">
            <ProviderDot provider={data.provider} className="size-2.5" />
            <span className="min-w-0 break-words">{data.modelName}</span>
          </p>
          <p className="mt-1 text-ink-muted">{data.reason}</p>
        </div>
        <dl className="space-y-1.5">
          <Row label="Task">{taskLabel(data.taskType)}</Row>
          <Row label="Priority">{PRIORITY_LABELS[data.priority]}</Row>
          <Row label="Evidence">
            {evidence?.trials
              ? `passed ${count(evidence.passes)} of ${count(evidence.trials)}`
              : "none yet"}
          </Row>
        </dl>

        {data.attempts.length > 1 && (
          <>
            <Rule />
            <ol className="space-y-1.5">
              {data.attempts.map((attempt, index) => (
                <li key={index} className="flex items-baseline justify-between gap-4">
                  <span className="min-w-0 break-words">
                    <span className="mr-2 font-mono text-ink-faint">{index + 1}</span>
                    {attempt.model}
                  </span>
                  <span
                    title={attempt.detail}
                    className={cn("shrink-0", attempt.outcome === "answered" ? "text-ok" : "text-warn")}
                  >
                    {OUTCOMES[attempt.outcome]}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}

        {data.verification && (
          <>
            <Rule />
            {checks.length ? (
              <ul className="space-y-1.5">
                {checks.map((check, index) => (
                  <li key={index} className="flex gap-2">
                    {check.passed ? (
                      <Check aria-label="Passed" className="mt-0.5 size-3.5 shrink-0 text-ok" />
                    ) : (
                      <X aria-label="Failed" className="mt-0.5 size-3.5 shrink-0 text-bad" />
                    )}
                    <span className="min-w-0 break-words">
                      {check.name}
                      {check.detail && <span className="text-ink-faint">: {check.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="flex gap-2 text-ink-muted">
                <CircleDashed aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                Nothing in this answer could be checked automatically.
              </p>
            )}
          </>
        )}

        {others.length > 0 && (
          <details className="group">
            <summary className="text-ink-muted hover:text-ink">
              {plural(others.length, "other model")} considered
            </summary>
            <ul className="mt-2 space-y-1.5">
              {others.map((candidate) => (
                <li
                  key={`${candidate.provider}/${candidate.model}`}
                  className="flex items-baseline justify-between gap-4"
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    <ProviderDot provider={candidate.provider} />
                    <span className="truncate">{candidate.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs text-ink-faint">
                    {candidate.evidence.trials
                      ? `${candidate.evidence.passes}/${candidate.evidence.trials}`
                      : "untested"}
                  </span>
                </li>
              ))}
            </ul>
            {Boolean(data.skipped?.length) && (
              <ul className="mt-3 space-y-1 text-ink-faint">
                {data.skipped!.slice(0, 6).map((skip) => (
                  <li key={`${skip.provider}/${skip.model}`} className="break-words">
                    Skipped {skip.model}: {skip.reason}
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}

        {data.latencyMs !== undefined && (
          <>
            <Rule />
            <dl className="space-y-1.5">
              <Row label="Time">{duration(data.latencyMs)}</Row>
              <Row label="Tokens">{count((data.inputTokens ?? 0) + (data.outputTokens ?? 0))}</Row>
              <div className="flex items-baseline justify-between pt-1 text-base font-semibold">
                <dt>Total</dt>
                <dd className="font-mono">$0.00</dd>
              </div>
            </dl>
          </>
        )}
        {children}
      </div>
    </div>
  );
}
