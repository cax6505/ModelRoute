import { cn } from "@/lib/utils";

const buttonLook = {
  primary:
    "bg-signal-fill text-white shadow-rest hover:bg-signal-fill-hover hover:shadow-raised",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-sunken",
  danger: "bg-bad-soft text-bad hover:brightness-95",
  ghost: "text-ink-muted hover:bg-sunken hover:text-ink",
};
const buttonSize = { sm: "h-8 px-3 text-[13px]", md: "h-10 px-4 text-sm", lg: "h-12 px-6 text-base" };

export type ButtonVariant = keyof typeof buttonLook;
export type ButtonSize = keyof typeof buttonSize;

/** For links that look like buttons, in server and client components alike. */
export const buttonClass = (
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
) =>
  cn(
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap",
    "transition-[background-color,box-shadow,color,transform,filter] duration-150 active:translate-y-px",
    "disabled:pointer-events-none disabled:opacity-50",
    buttonLook[variant],
    buttonSize[size],
  );
