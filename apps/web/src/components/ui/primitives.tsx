import {
  ArcRings,
  DotCircle,
  DotSquare,
  EmptyState as SharedEmptyState,
  NoiseRings,
  WaveBars,
} from "@pluma/ui";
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
  "btn-tactile inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[13px] font-medium tracking-[-0.01em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-70 [&_svg]:shrink-0";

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
    sm: "min-h-10 px-2.5 text-xs lg:min-h-7",
    md: "px-3 lg:min-h-8",
    icon: "btn-tactile-icon size-10 shrink-0 lg:size-8 lg:min-h-8",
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
        className={`min-h-10 lg:min-h-8 ${controlBase} ${controlWidth(className)} ${className}`}
        {...props}
      />
    );
  },
);

export const FileInput = forwardRef<
  HTMLInputElement,
  Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
    fileName?: string | null | undefined;
    buttonLabel?: string;
    emptyLabel?: string;
  }
>(function FileInputLocal(
  {
    className = "",
    fileName,
    buttonLabel = "Selecionar arquivo",
    emptyLabel = "Nenhum arquivo selecionado",
    ...props
  },
  ref,
) {
  return (
    <span
      className={`flex min-h-10 w-full min-w-0 flex-wrap items-center gap-2 rounded-md border border-clinical-border-strong bg-clinical-surface px-2 py-1 text-sm text-clinical-text transition-[border-color,box-shadow] duration-[var(--motion-duration-fast)] has-[:disabled]:opacity-60 has-[:focus-visible]:border-clinical-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-clinical-primary/20 lg:min-h-8 ${className}`}
    >
      <input ref={ref} type="file" className="sr-only" {...props} />
      <span
        aria-hidden="true"
        className="inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded border border-clinical-border-strong bg-clinical-surface-subtle px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-elevated"
      >
        {buttonLabel}
      </span>
      <span
        aria-hidden="true"
        className="min-w-0 flex-1 truncate text-xs font-normal text-clinical-muted"
      >
        {fileName || emptyLabel}
      </span>
    </span>
  );
});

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
      className={`min-h-10 lg:min-h-8 ${controlBase} ${controlWidth(className, fullWidth)} ${className}`}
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
      className={`soft-shadow min-w-0 rounded-[18px] border border-clinical-border bg-clinical-surface p-3 ${className}`}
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
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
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

export type ActivityKind =
  | "load"
  | "search"
  | "ping"
  | "upload"
  | "process"
  | "await"
  | "read"
  | "edit"
  | "analyze"
  | "sync"
  | "download"
  | "listen"
  | "voice"
  | "vault"
  | "transfer"
  | "assemble";

export function ActivityIcon({
  kind = "load",
  size = 18,
  className = "text-clinical-primary",
}: {
  kind?: ActivityKind;
  size?: number;
  className?: string;
}) {
  switch (kind) {
    case "read":
    case "edit":
      return <DotSquare animation={kind} size={size} decorative className={className} />;
    case "analyze":
    case "listen":
      return <NoiseRings animation={kind} size={size} decorative className={className} />;
    case "voice":
      return <WaveBars animation="think" size={size} decorative className={className} />;
    case "vault":
      return <ArcRings animation="work" size={size} decorative className={className} />;
    case "transfer":
    case "assemble":
      return <ArcRings animation={kind} size={size} decorative className={className} />;
    case "sync":
      return (
        <NoiseRings
          animation="transfer"
          direction="out"
          size={size}
          decorative
          className={className}
        />
      );
    case "download":
      return (
        <NoiseRings
          animation="transfer"
          direction="in"
          size={size}
          decorative
          className={className}
        />
      );
    case "load":
    case "search":
    case "ping":
    case "upload":
    case "process":
    case "await":
      return <DotCircle animation={kind} size={size} decorative className={className} />;
  }
}

export function LoadingNotice({
  kind = "load",
  size = 18,
  className = "text-sm text-clinical-muted",
  iconClassName = "text-clinical-primary",
  children,
}: {
  kind?: ActivityKind;
  size?: number;
  className?: string;
  iconClassName?: string;
  children: ReactNode;
}) {
  return (
    <output className={`inline-flex items-center gap-2 ${className}`}>
      <ActivityIcon kind={kind} size={size} className={iconClassName} />
      <span>{children}</span>
    </output>
  );
}
