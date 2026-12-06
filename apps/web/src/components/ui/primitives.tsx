import { EmptyState as SharedEmptyState } from "@medsuite/ui";
import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  Ref,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { forwardRef } from "react";

const buttonBase =
  "btn-tactile inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[13px] font-medium tracking-[-0.01em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-50";

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "ai";
  size?: "sm" | "md" | "icon";
  ref?: Ref<HTMLButtonElement>;
}) {
  const variantClass = {
    primary: "btn-primary border border-transparent",
    secondary:
      "btn-surface-press border border-clinical-border-strong bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle",
    ghost: "border border-transparent text-clinical-text hover:bg-clinical-surface-subtle",
    danger:
      "btn-surface-press border border-clinical-danger/35 bg-clinical-danger-surface text-clinical-danger-ink hover:border-clinical-danger/70",
    ai: "btn-surface-press border border-clinical-accent/30 bg-clinical-accent-surface text-clinical-accent-ink hover:border-clinical-accent/55",
  }[variant];
  const sizeClass = {
    sm: "min-h-8 px-2.5 text-xs md:min-h-7",
    md: "px-3 md:min-h-8",
    icon: "btn-tactile-icon size-9 shrink-0 md:size-8 md:min-h-8",
  }[size];

  return (
    <button className={`${buttonBase} ${variantClass} ${sizeClass} ${className}`} {...props} />
  );
}

const controlBase =
  "rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 text-sm text-clinical-text outline-none transition-[border-color,box-shadow] duration-[var(--motion-duration-fast)] placeholder:text-clinical-muted/80 focus:border-clinical-primary focus:ring-2 focus:ring-clinical-primary/20 disabled:opacity-60";

function controlWidth(className: string, fullWidth = true) {
  if (/(?:^|\s)w-\S+/u.test(className)) return "";
  return fullWidth ? "w-full" : "w-fit";
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function InputLocal({ className = "", ...props }, ref) {
    return (
      <input
        ref={ref}
        className={`min-h-9 md:min-h-8 ${controlBase} ${controlWidth(className)} ${className}`}
        {...props}
      />
    );
  },
);

export function Textarea({
  className = "",
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return (
    <textarea
      className={`min-h-20 py-1.5 ${controlBase} ${controlWidth(className)} ${className}`}
      {...props}
    />
  );
}

export function Select({
  className = "",
  fullWidth = true,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  fullWidth?: boolean;
  ref?: Ref<HTMLSelectElement>;
}) {
  return (
    <select
      className={`min-h-9 md:min-h-8 ${controlBase} ${controlWidth(className, fullWidth)} ${className}`}
      {...props}
    />
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1 text-xs font-medium text-clinical-text">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={`soft-shadow min-w-0 rounded-lg border border-clinical-border bg-clinical-surface p-3.5 md:p-4 ${className}`}
    >
      {children}
    </section>
  );
}

export function SectionHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h2 className="text-[14px] font-medium tracking-[-0.02em] text-clinical-text">{title}</h2>
        {description ? <p className="mt-0.5 text-xs text-clinical-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <SharedEmptyState>{children}</SharedEmptyState>;
}

export function Kbd({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={`inline-flex items-center rounded-sm border border-clinical-border bg-clinical-surface-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-clinical-muted ${className}`}
    >
      {children}
    </kbd>
  );
}

export function Badge({
  children,
  tone = "slate",
}: {
  children: ReactNode;
  tone?: "slate" | "green" | "amber" | "red" | "blue" | "accent";
}) {
  const toneClass = {
    slate: "border-clinical-border bg-clinical-surface-subtle text-clinical-muted",
    green: "border-clinical-success/25 bg-clinical-success-surface text-clinical-success-ink",
    amber: "border-clinical-warning/30 bg-clinical-warning-surface text-clinical-warning-ink",
    red: "border-clinical-danger/30 bg-clinical-danger-surface text-clinical-danger-ink",
    blue: "border-clinical-info/25 bg-clinical-info-surface text-clinical-info-ink",
    accent: "border-clinical-accent/25 bg-clinical-accent-surface text-clinical-accent-ink",
  }[tone];

  return (
    <span
      className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[11px] leading-tight font-medium tabular-nums transition-colors duration-[var(--motion-duration-fast)] ${toneClass}`}
    >
      {children}
    </span>
  );
}
