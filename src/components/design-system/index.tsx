"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Tooltip } from "@base-ui/react/tooltip";
import { Check, Copy, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { buttonClass, type ButtonSize, type ButtonVariant } from "./button-class";

export { buttonClass };

// ─── Identity ────────────────────────────────────────────────

/** Decorative: always place the provider or model name beside it. */
export function ProviderDot({ provider, className }: { provider: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block size-2 shrink-0 rounded-full", className)}
      style={{ backgroundColor: `var(--${provider}, var(--ink-faint))` }}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-display text-xl font-semibold tracking-tight", className)}>
      Model<span className="text-signal-ink">Route</span>
    </span>
  );
}

// ─── Actions ─────────────────────────────────────────────────

export function Button({
  variant,
  size,
  busy = false,
  icon,
  className,
  disabled,
  children,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean;
  icon?: ReactNode;
}) {
  return (
    <button
      type={type}
      className={cn(buttonClass(variant, size), className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...props}
    >
      {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Tip text={label}>
      <button
        type="button"
        aria-label={label}
        className={cn(
          "inline-flex size-9 shrink-0 items-center justify-center rounded-sm text-ink-muted transition-colors hover:bg-sunken hover:text-ink disabled:pointer-events-none disabled:opacity-40",
          className,
        )}
        {...props}
      >
        {children}
      </button>
    </Tip>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1800);
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={copy}
      icon={
        state === "copied" ? (
          <Check aria-hidden="true" className="size-3.5 text-ok" />
        ) : (
          <Copy aria-hidden="true" className="size-3.5" />
        )
      }
    >
      <span aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}
      </span>
    </Button>
  );
}

export function Tip({ text, children }: { text: ReactNode; children: ReactElement }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger delay={250} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className="z-[70]">
          <Tooltip.Popup className="max-w-72 rounded-sm bg-ink px-2.5 py-1.5 text-xs text-canvas shadow-floating">
            {text}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-[5px] border border-line-strong px-1.5 font-mono text-[11px] leading-[18px] text-ink-faint">
      {children}
    </kbd>
  );
}

// ─── Choices ─────────────────────────────────────────────────

export function SegmentedControl<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; hint?: string }>;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <fieldset className={cn("inline-flex rounded-md bg-sunken p-1", className)}>
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          title={option.hint}
          className="relative flex-1 cursor-pointer rounded-sm px-3 py-1.5 text-center text-[13px] whitespace-nowrap text-ink-muted transition-colors hover:text-ink has-checked:bg-segment has-checked:font-medium has-checked:text-ink has-checked:shadow-rest has-focus-visible:outline-2 has-focus-visible:outline-signal"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative h-7 w-12 shrink-0 rounded-full border transition-colors duration-200 disabled:opacity-50",
        checked ? "border-transparent bg-signal-fill" : "border-line-strong bg-sunken",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute top-1/2 left-[3px] size-5 -translate-y-1/2 rounded-full bg-white shadow-rest transition-transform duration-200 ease-standard",
          checked && "translate-x-5",
        )}
      />
    </button>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[13px] font-medium">
        {label}
      </label>
      {children({
        id,
        ...(note ? { "aria-describedby": `${id}-note` } : {}),
        ...(error ? { "aria-invalid": true as const } : {}),
      })}
      {note && (
        <p id={`${id}-note`} className={cn("text-xs", error ? "text-bad" : "text-ink-faint")}>
          {note}
        </p>
      )}
    </div>
  );
}

// ─── Containers ──────────────────────────────────────────────

export function Card({
  title,
  description,
  action,
  children,
  className,
  flush = false,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Let the content reach the card's edges, for tables. */
  flush?: boolean;
}) {
  return (
    <section
      className={cn("snow-top snow-foot min-w-0 rounded-lg border border-line bg-surface shadow-rest", className)}
    >
      {(title || action) && (
        <header className="flex flex-wrap items-start justify-between gap-3 px-5 pt-5 pb-4">
          <div className="min-w-0">
            {title && <h2 className="text-base font-semibold">{title}</h2>}
            {description && (
              <p className="mt-0.5 max-w-2xl text-[13px] text-ink-muted">{description}</p>
            )}
          </div>
          {action}
        </header>
      )}
      <div className={cn(!flush && "px-5 pb-5", !flush && !title && !action && "pt-5")}>
        {children}
      </div>
    </section>
  );
}

export function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="snow-top snow-foot rounded-lg border border-line bg-surface p-5 shadow-rest">
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="mt-1 font-display text-[28px] leading-9 font-semibold tracking-tight">{value}</p>
      {note && <p className="mt-1 text-xs text-ink-faint">{note}</p>}
    </div>
  );
}

const tones = {
  neutral: "bg-sunken text-ink-muted",
  signal: "bg-signal-soft text-signal-ink",
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
};
export type Tone = keyof typeof tones;

export function Chip({
  tone = "neutral",
  icon,
  children,
  className,
}: {
  tone?: Tone;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        tones[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

/** A thin bar for what is left of an allowance. */
export function Meter({ value, label }: { value: number; label: string }) {
  const share = Math.max(0, Math.min(1, value));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-sunken"
    >
      <div
        className={cn(
          "h-full origin-left rounded-full transition-transform duration-500 ease-emphasized",
          share <= 0.1 ? "bg-bad" : share <= 0.3 ? "bg-warn" : "bg-ink",
        )}
        style={{ transform: `scaleX(${share})` }}
      />
    </div>
  );
}

// ─── States ──────────────────────────────────────────────────

export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("skeleton block rounded-sm", className)} />;
}

export function LoadingCards({ count = 3 }: { count?: number }) {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading</span>
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} className="h-36 rounded-lg" />
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  children,
  action,
  icon,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      {icon && <div className="mb-4 text-ink-faint">{icon}</div>}
      <h3 className="text-base font-semibold">{title}</h3>
      {children && <p className="mt-1 max-w-sm text-ink-muted">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Notice({
  tone = "warn",
  title,
  children,
  action,
}: {
  tone?: "warn" | "bad" | "neutral";
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "bad" ? "alert" : undefined}
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-md border border-line px-4 py-3",
        tone === "warn" ? "bg-warn-soft" : tone === "bad" ? "bg-bad-soft" : "bg-sunken",
      )}
    >
      {tone !== "neutral" && (
        <TriangleAlert
          aria-hidden="true"
          className={cn("size-4 shrink-0", tone === "warn" ? "text-warn" : "text-bad")}
        />
      )}
      <div className="min-w-0 flex-1 basis-56">
        {title && <p className="font-medium">{title}</p>}
        <div className="text-[13px] text-ink-muted">{children}</div>
      </div>
      {action}
    </div>
  );
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Notice
      tone="bad"
      title="This could not be loaded"
      action={
        <Button variant="secondary" size="sm" onClick={retry}>
          Try again
        </Button>
      }
    >
      {message}
    </Notice>
  );
}

// ─── Page and overlays ───────────────────────────────────────

export function Page({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 pt-6 pb-16 sm:px-6 lg:px-8 lg:pt-8">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-9 font-semibold">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-ink-muted">{description}</p>}
        </div>
        {action}
      </header>
      {children}
    </div>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  description,
  side = "right",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  side?: "left" | "right";
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="sheet-backdrop fixed inset-0 z-50 bg-black/35" />
        <Dialog.Popup
          style={{ "--sheet-from": side === "left" ? "-24px" : "24px" } as React.CSSProperties}
          className={cn(
            "sheet fixed inset-y-0 z-50 flex flex-col overflow-y-auto overscroll-contain bg-surface shadow-floating outline-none",
            side === "left" ? "left-0 w-[264px]" : "right-0 w-full max-w-xl",
          )}
        >
          <div
            className={cn(
              "flex items-start justify-between gap-4",
              side === "left" ? "sr-only" : "px-6 pt-6 pb-4",
            )}
          >
            <div>
              <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
              {description && (
                <Dialog.Description className="mt-0.5 text-[13px] text-ink-muted">
                  {description}
                </Dialog.Description>
              )}
            </div>
            <Dialog.Close
              aria-label="Close"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-sm text-ink-muted hover:bg-sunken hover:text-ink"
            >
              <X aria-hidden="true" className="size-4" />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Ask before something that cannot be undone. */
export function ConfirmButton({
  children,
  title,
  body,
  confirm,
  onConfirm,
  ...button
}: Omit<Parameters<typeof Button>[0], "onClick" | "title"> & {
  title: string;
  body: string;
  confirm: string;
  onConfirm: () => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };
  return (
    <>
      <Button {...button} onClick={() => setOpen(true)}>
        {children}
      </Button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="sheet-backdrop fixed inset-0 z-50 bg-black/35" />
          <Dialog.Popup className="sheet-backdrop fixed inset-x-4 top-1/2 z-50 mx-auto max-w-md -translate-y-1/2 rounded-lg bg-surface p-6 shadow-floating outline-none">
            <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
            <Dialog.Description className="mt-2 text-ink-muted">{body}</Dialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <Button variant="danger" busy={busy} onClick={run}>
                {confirm}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

export const th = "px-5 py-2.5 text-left text-xs font-medium text-ink-faint whitespace-nowrap";
export const td = "px-5 py-3 align-middle";
