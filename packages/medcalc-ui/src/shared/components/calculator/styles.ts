export type CalculatorTone =
  "neutral" | "sage" | "periwinkle" | "rose" | "warning" | "danger" | "info" | "success";

export type CalculatorDensity = "compact" | "comfortable";

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

export const calculatorCanvasClassName =
  "text-clinical-text [--calculator-gap:0.625rem] [--calculator-stack-gap:0.5rem]";

export const calculatorInputClassName = cx(
  "min-h-9 w-full rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 py-1.5 text-sm font-medium tabular-nums text-clinical-text transition-[border-color,box-shadow] duration-[var(--motion-duration-fast)] placeholder:text-clinical-muted/80 focus:border-clinical-primary focus:ring-2 focus:ring-clinical-primary/20 aria-invalid:border-clinical-danger",
  "disabled:cursor-not-allowed disabled:opacity-60",
);

export const calculatorSelectClassName = cx(
  "min-h-9 w-full rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 py-1.5 text-sm font-medium text-clinical-text transition-[border-color,box-shadow] duration-[var(--motion-duration-fast)] placeholder:text-clinical-muted/80 focus:border-clinical-primary focus:ring-2 focus:ring-clinical-primary/20 aria-invalid:border-clinical-danger",
  "disabled:cursor-not-allowed disabled:opacity-60",
);

export const calculatorLabelClassName = "mb-1 block text-xs font-medium text-clinical-muted";

export const calculatorLegendClassName = "mb-1 block text-xs font-medium text-clinical-muted";

export const calculatorHelperClassName = "mt-1 text-xs leading-relaxed text-clinical-muted";

export const calculatorErrorClassName = "mt-1 text-xs font-medium text-clinical-danger-ink";

export const calculatorInsetClassName = cx(
  "rounded-lg border border-clinical-border bg-clinical-surface-subtle px-2.5 py-2",
);

export const calculatorInteractiveFocusClassName = cx(
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-clinical-primary focus-visible:ring-offset-2 focus-visible:ring-offset-clinical-bg",
);

export const calculatorToneFocusClassName: Record<CalculatorTone, string> = {
  danger: "focus:border-rose-300 focus:ring-rose-200 dark:focus:ring-rose-900/40",
  info: "focus:border-slate-300 focus:ring-slate-200 dark:focus:ring-slate-700",
  neutral: "focus:border-slate-300 focus:ring-slate-200 dark:focus:ring-slate-700",
  periwinkle: "focus:border-slate-300 focus:ring-slate-200 dark:focus:ring-slate-700",
  rose: "focus:border-slate-300 focus:ring-slate-200 dark:focus:ring-slate-700",
  sage: "focus:border-slate-300 focus:ring-slate-200 dark:focus:ring-slate-700",
  success: "focus:border-emerald-300 focus:ring-emerald-200 dark:focus:ring-emerald-900/40",
  warning: "focus:border-amber-300 focus:ring-amber-200 dark:focus:ring-amber-900/40",
};

export const calculatorListClassName = "space-y-1.5 text-sm text-clinical-text";

export const calculatorSurfaceClassName = cx(
  "rounded-lg border border-clinical-border bg-clinical-surface text-clinical-text soft-shadow",
);

// Decorative tones (sage/periwinkle/rose/info) are aliases of neutral:
// colour in a calculator means severity (warning/danger), a confirmed
// good state (success) or selection (neutral.selected = primary) — never
// decoration per instrument (UI guides audit D-51). The names stay in the
// type so existing call sites keep compiling; new code should use
// "neutral" unless the tone carries one of those meanings.
const neutralTone = {
  panel: "",
  panelHover: "hover:border-clinical-border-strong",
  accent: "bg-clinical-border-strong",
  eyebrow: "text-clinical-muted",
  title: "text-clinical-text",
  badge: "border border-clinical-border bg-clinical-surface-subtle text-clinical-muted",
  note: "border-clinical-border bg-clinical-surface-subtle text-clinical-text",
  metric: "border-clinical-border bg-clinical-surface-subtle text-clinical-text",
  selected: "border-clinical-primary bg-clinical-primary text-clinical-primary-foreground",
  option:
    "border-clinical-border bg-clinical-surface text-clinical-text hover:border-clinical-border-strong hover:bg-clinical-surface-subtle",
  result: "border-clinical-border bg-clinical-surface",
  resultValue: "text-clinical-text",
};

export const calculatorToneStyles: Record<
  CalculatorTone,
  {
    panel: string;
    panelHover: string;
    accent: string;
    eyebrow: string;
    title: string;
    badge: string;
    note: string;
    metric: string;
    selected: string;
    option: string;
    result: string;
    resultValue: string;
  }
> = {
  neutral: neutralTone,
  sage: neutralTone,
  periwinkle: neutralTone,
  rose: neutralTone,
  info: neutralTone,
  warning: {
    panel: "border-amber-200 bg-amber-50/80 dark:border-amber-900/70 dark:bg-amber-950/20",
    panelHover: "hover:border-amber-300 dark:hover:border-amber-800",
    accent: "bg-amber-500",
    eyebrow: "text-amber-700 dark:text-amber-300",
    title: "text-amber-950 dark:text-amber-100",
    badge:
      "border border-amber-200 bg-white/80 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300",
    note: "border-amber-200 bg-amber-50/90 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/30 dark:text-amber-100",
    metric:
      "border-amber-200 bg-white/80 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100",
    selected:
      "border-amber-800 bg-amber-800 text-white shadow-sm dark:border-amber-300 dark:bg-amber-800 dark:text-white",
    option:
      "border-amber-200 bg-white/80 text-amber-950 hover:border-amber-300 hover:bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-100 dark:hover:border-amber-800 dark:hover:bg-amber-950/30",
    result:
      "border-amber-200 bg-gradient-to-br from-amber-50 to-white dark:border-amber-900/70 dark:from-amber-950/30 dark:to-clinical-surface",
    resultValue: "text-amber-950 dark:text-amber-100",
  },
  danger: {
    panel: "border-rose-200 bg-rose-50/80 dark:border-rose-900/70 dark:bg-rose-950/25",
    panelHover: "hover:border-rose-300 dark:hover:border-rose-800",
    accent: "bg-rose-600",
    eyebrow: "text-rose-700 dark:text-rose-300",
    title: "text-rose-950 dark:text-rose-100",
    badge:
      "border border-rose-200 bg-white/80 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300",
    note: "border-rose-200 bg-rose-50/90 text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/30 dark:text-rose-100",
    metric:
      "border-rose-200 bg-white/80 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-100",
    selected:
      "border-rose-800 bg-rose-800 text-white shadow-sm dark:border-rose-300 dark:bg-rose-800 dark:text-white",
    option:
      "border-rose-200 bg-white/80 text-rose-950 hover:border-rose-300 hover:bg-rose-50 dark:border-rose-900/60 dark:bg-rose-950/20 dark:text-rose-100 dark:hover:border-rose-800 dark:hover:bg-rose-950/30",
    result:
      "border-rose-200 bg-gradient-to-br from-rose-50 to-white dark:border-rose-900/70 dark:from-rose-950/30 dark:to-clinical-surface",
    resultValue: "text-rose-950 dark:text-rose-100",
  },
  success: {
    panel: "border-emerald-200 bg-emerald-50/80 dark:border-emerald-900/70 dark:bg-emerald-950/25",
    panelHover: "hover:border-emerald-300 dark:hover:border-emerald-800",
    accent: "bg-emerald-500",
    eyebrow: "text-emerald-700 dark:text-emerald-300",
    title: "text-emerald-950 dark:text-emerald-100",
    badge:
      "border border-emerald-200 bg-white/80 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/50 dark:text-emerald-300",
    note: "border-emerald-200 bg-emerald-50/90 text-emerald-900 dark:border-emerald-900/70 dark:bg-emerald-950/30 dark:text-emerald-100",
    metric:
      "border-emerald-200 bg-white/80 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-100",
    selected:
      "border-emerald-800 bg-emerald-800 text-white shadow-sm dark:border-emerald-300 dark:bg-emerald-800 dark:text-white",
    option:
      "border-emerald-200 bg-white/80 text-emerald-950 hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/20 dark:text-emerald-100 dark:hover:border-emerald-800 dark:hover:bg-emerald-950/30",
    result:
      "border-emerald-200 bg-gradient-to-br from-emerald-50 to-white dark:border-emerald-900/70 dark:from-emerald-950/30 dark:to-clinical-surface",
    resultValue: "text-emerald-950 dark:text-emerald-100",
  },
};
