import { Skeleton } from "@pluma/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../components/ui/primitives";

/**
 * Local feedback shapes for the library/assistant/pending/MedCalc/settings
 * areas (UI audit lot 4, fronts D+E). PageSkeleton/ListSkeleton live in
 * components/page-skeleton.tsx (another front); these reuse the shared
 * Skeleton primitive with the shapes these screens actually render.
 *
 * Skeletons reserve their final space immediately but only become visible
 * after a short delay, so fast loads do not flash. The sr-only status is
 * announced right away. Skeleton bars never imply clinical content.
 */
export function Delayed({ children, className = "" }: { children: ReactNode; className?: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 150);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div
      aria-hidden="true"
      className={`transition-opacity duration-200 motion-reduce:transition-none ${
        visible ? "opacity-100" : "opacity-0"
      } ${className}`}
    >
      {children}
    </div>
  );
}

function LoadingStatus({ label }: { label: string }) {
  return (
    <output className="absolute" aria-label={label}>
      <span className="sr-only">{label}</span>
    </output>
  );
}

/** Card-grid skeleton matching LibraryCard-style lists. */
export function CardsSkeleton({
  label,
  cards = 4,
  className = "grid gap-3 lg:grid-cols-2",
}: {
  label: string;
  cards?: number;
  className?: string;
}) {
  return (
    <div className="relative" aria-busy="true">
      <LoadingStatus label={label} />
      <Delayed className={className}>
        {Array.from({ length: cards }, (_, index) => (
          <div
            key={index}
            className="grid min-h-32 content-start gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-4"
          >
            <Skeleton className="h-3 w-24 max-w-full" />
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </Delayed>
    </div>
  );
}

/** Row-list skeleton matching settings/pending list rows. */
export function RowsSkeleton({
  label,
  rows = 3,
  rowClassName = "min-h-16",
}: {
  label: string;
  rows?: number;
  rowClassName?: string;
}) {
  return (
    <div className="relative grid gap-2" aria-busy="true">
      <LoadingStatus label={label} />
      <Delayed className="grid gap-2">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            className={`grid content-center gap-2 rounded-lg border border-clinical-border bg-clinical-surface p-3 ${rowClassName}`}
          >
            <Skeleton className="h-4 w-52 max-w-full" />
            <Skeleton className="h-3 w-32 max-w-full" />
          </div>
        ))}
      </Delayed>
    </div>
  );
}

/** Message-shaped skeleton for the assistant thread. */
export function MessagesSkeleton({ label }: { label: string }) {
  return (
    <div
      className="relative mx-auto grid w-full max-w-3xl gap-5 px-4 py-5 sm:px-6"
      aria-busy="true"
    >
      <LoadingStatus label={label} />
      <Delayed className="grid gap-5">
        <div className="ml-auto grid w-2/3 gap-2 rounded-2xl rounded-br-sm bg-clinical-surface-subtle px-4 py-3">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-3/5" />
        </div>
        <div className="grid gap-2 px-1 py-1">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-2/3" />
        </div>
        <div className="ml-auto grid w-1/2 gap-2 rounded-2xl rounded-br-sm bg-clinical-surface-subtle px-4 py-3">
          <Skeleton className="h-4 w-full" />
        </div>
      </Delayed>
    </div>
  );
}

/** Document-shaped skeleton for print review (generic lines only). */
export function DocumentSkeleton({ label }: { label: string }) {
  return (
    <div className="relative grid min-h-96 content-start gap-3 py-4" aria-busy="true">
      <LoadingStatus label={label} />
      <Delayed className="grid content-start gap-3">
        <Skeleton className="h-6 w-64 max-w-full" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </Delayed>
    </div>
  );
}

const ptBrDomainGuidance =
  /(?:[áàâãéêíóôõúç]|\b(?:exige|obrigat|pol[ií]tica|provedor|modelo|cofre|sess[aã]o|paciente|senha|permiss[aã]o|conflito|revis[aã]o|indispon[ií]vel|inv[aá]lid|tente|verifique|aguarde|nenhum|permitid|autorizad))/iu;
const technicalErrorDetail =
  /(?:undefined|null|stack|exception|econn|enoent|http \d{3}|status \d{3}|\bat \w+\s*\(|error:|failed to fetch|network ?error|load failed|fetch failed|syntaxerror|typeerror|unexpected token|expected |missing key|invalid (?:type|input)|is missing\b)/iu;

function actionableServerMessage(error: unknown): string | undefined {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\n")) return undefined;
  if (technicalErrorDetail.test(trimmed)) return undefined;
  return ptBrDomainGuidance.test(trimmed) ? trimmed : undefined;
}

/**
 * Consistent error surface: surfaces intentional pt-BR domain/policy
 * guidance directly; falls back to clear local guidance (with technical detail
 * collapsed) for raw runtime, network, or English errors.
 */
export function ErrorNotice({
  error,
  message,
  onRetry,
  className = "",
}: {
  error: unknown;
  message: string;
  onRetry?: (() => void) | undefined;
  className?: string;
}) {
  if (!error) return null;
  const guidance = actionableServerMessage(error);
  const detail =
    error instanceof Error ? error.message : typeof error === "string" ? error : undefined;
  const headline = guidance ?? message;
  const showTechnical = !guidance && Boolean(detail && detail !== message);
  return (
    <div
      role="alert"
      className={`grid gap-2 rounded-lg border border-clinical-danger/40 bg-clinical-danger-surface p-3 text-sm text-clinical-text ${className}`}
    >
      <p>{headline}</p>
      {onRetry || showTechnical ? (
        <div className="flex flex-wrap items-center gap-2">
          {onRetry ? (
            <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
              Tentar novamente
            </Button>
          ) : null}
          {showTechnical ? (
            <details className="text-xs text-clinical-muted">
              <summary className="cursor-pointer">Detalhes técnicos</summary>
              <p className="mt-1 break-words">{detail}</p>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
