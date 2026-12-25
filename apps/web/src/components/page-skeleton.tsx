import { Skeleton } from "@pluma/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Panel } from "./ui/primitives";

/**
 * Shared loading placeholders, one per content shape (page, list, card,
 * detail, form, calendar, dashboard, panel). Skeletons only stand in for a
 * real wait (network/disk/chunk) and never carry readable placeholder text
 * or numbers that could be mistaken for clinical data; the only text is the
 * screen-reader announcement. `Skeleton` already respects
 * prefers-reduced-motion via `motion-safe:animate-pulse`.
 *
 * A short delay keeps fast loads from flashing a skeleton: the shape is
 * rendered invisible (reserving its layout) and only becomes visible if the
 * wait outlasts the threshold.
 */
const SKELETON_DELAY_MS = 150;

function DelayedSkeleton({ label, children }: { label: string; children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), SKELETON_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div className="relative" aria-busy="true">
      <output className="absolute" aria-label={label}>
        <span className="sr-only">{label}...</span>
      </output>
      <div aria-hidden="true" className={visible ? undefined : "invisible"}>
        {children}
      </div>
    </div>
  );
}

function TitleAndActions() {
  return (
    <>
      <Skeleton className="h-7 w-40" />
      <div className="flex gap-2">
        <Skeleton className="h-9 w-36" />
        <Skeleton className="h-9 w-24" />
      </div>
    </>
  );
}

function PanelLines({ rows = 3 }: { rows?: number }) {
  return (
    <div className="grid gap-3">
      <Skeleton className="h-5 w-32" />
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className={index === rows - 1 ? "h-4 w-2/3" : "h-4 w-full"} />
      ))}
    </div>
  );
}

export type PageSkeletonVariant = "page" | "list" | "detail" | "form" | "calculator";

export function PageSkeleton({ variant = "page" }: { variant?: PageSkeletonVariant }) {
  if (variant === "list") {
    return (
      <DelayedSkeleton label="Carregando tela">
        <div className="grid gap-5">
          <TitleAndActions />
          <Panel>
            <ListRows rows={6} />
          </Panel>
        </div>
      </DelayedSkeleton>
    );
  }
  if (variant === "detail") {
    return (
      <DelayedSkeleton label="Carregando tela">
        <div className="grid gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <Skeleton className="size-10 rounded-full" />
            <div className="grid gap-2">
              <Skeleton className="h-6 w-56 max-w-full" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="ml-auto h-9 w-32" />
          </div>
          <Skeleton className="h-9 w-full" />
          <Panel>
            <PanelLines rows={4} />
          </Panel>
        </div>
      </DelayedSkeleton>
    );
  }
  if (variant === "form" || variant === "calculator") {
    return (
      <DelayedSkeleton label="Carregando tela">
        <div className="grid gap-5">
          <TitleAndActions />
          <Panel className="grid max-w-2xl gap-4">
            {Array.from({ length: variant === "calculator" ? 5 : 4 }, (_, index) => (
              <div key={index} className="grid gap-2">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-10 w-full" />
              </div>
            ))}
            <Skeleton className="h-10 w-40" />
          </Panel>
        </div>
      </DelayedSkeleton>
    );
  }
  return (
    <DelayedSkeleton label="Carregando tela">
      <div className="grid gap-5">
        <TitleAndActions />
        <div className="grid gap-4 md:grid-cols-2">
          <Panel>
            <PanelLines rows={2} />
          </Panel>
          <Panel>
            <PanelLines rows={2} />
          </Panel>
        </div>
      </div>
    </DelayedSkeleton>
  );
}

function ListRows({ rows }: { rows: number }) {
  return (
    <div className="divide-y divide-clinical-border">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="grid gap-2 py-3">
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="h-3 w-28" />
        </div>
      ))}
    </div>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <DelayedSkeleton label="Carregando lista">
      <ListRows rows={rows} />
    </DelayedSkeleton>
  );
}

/** Skeleton for one overview/document section, in the shape of preview rows. */
export function PanelSkeleton({
  rows = 3,
  label = "Carregando seção",
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <DelayedSkeleton label={label}>
      <div className="divide-y divide-clinical-border">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="grid gap-1.5 py-2.5 first:pt-0 last:pb-0">
            <Skeleton className="h-4 w-3/5 max-w-full" />
            <Skeleton className="h-3 w-2/5" />
          </div>
        ))}
      </div>
    </DelayedSkeleton>
  );
}

export function CardSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <DelayedSkeleton label="Carregando lista">
      <div className="grid gap-2.5">
        {Array.from({ length: cards }, (_, index) => (
          <div key={index} className="grid gap-2 rounded-lg border border-clinical-border p-3">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        ))}
      </div>
    </DelayedSkeleton>
  );
}

/** Agenda day/week/month grid shape, instead of a list skeleton. */
export function CalendarSkeleton({ columns = 7 }: { columns?: number }) {
  return (
    <DelayedSkeleton label="Carregando agenda">
      <Panel>
        <div
          className="grid gap-px overflow-hidden rounded-md bg-clinical-border"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns * 4 }, (_, index) => (
            <div
              key={index}
              className="grid min-h-20 content-start gap-1.5 bg-clinical-surface p-2"
            >
              <Skeleton className="h-3 w-8" />
              {index % 3 === 0 ? <Skeleton className="h-5 w-full" /> : null}
            </div>
          ))}
        </div>
      </Panel>
    </DelayedSkeleton>
  );
}

/** Dashboard shape: today's queue beside the new-appointment form. */
export function DashboardSkeleton({ withForm = true }: { withForm?: boolean }) {
  return (
    <DelayedSkeleton label="Carregando painel">
      <div
        className={
          withForm ? "grid gap-2.5 md:gap-3 xl:grid-cols-[1.25fr_0.75fr]" : "grid gap-2.5 md:gap-3"
        }
      >
        <Panel>
          <PanelLines rows={1} />
          <ListRows rows={4} />
        </Panel>
        {withForm ? (
          <Panel className="grid content-start gap-4">
            <Skeleton className="h-5 w-32" />
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="grid gap-2">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-10 w-full" />
              </div>
            ))}
            <Skeleton className="h-10 w-full" />
          </Panel>
        ) : null}
      </div>
    </DelayedSkeleton>
  );
}

/**
 * Discreet signal that already-visible data is being refreshed (placeholder
 * data from the previous query). Keeps stale content from posing as current
 * without replacing it with a skeleton.
 */
export function UpdatingNotice({ label = "Atualizando…" }: { label?: string }) {
  return (
    <output
      className="inline-flex items-center gap-1.5 text-xs text-clinical-muted"
      aria-live="polite"
    >
      <span
        aria-hidden="true"
        className="size-2 rounded-full bg-clinical-warning motion-safe:animate-pulse"
      />
      {label}
    </output>
  );
}
