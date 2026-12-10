import { useQuery } from "@tanstack/react-query";
import type { ClinicalRevision, RevisionEntityType } from "@medsuite/contracts/revision";
import { Skeleton } from "@medsuite/ui";
import { Button, EmptyState } from "../../components/ui/primitives";
import { listClinicalRevisions, queryKeys } from "../../lib/api";
import { buildRevisionDiff } from "../../lib/revision-diff";
import { formatDateTime } from "./helpers";

export function RevisionHistory({
  entityType,
  entityId,
  title,
}: {
  entityType: RevisionEntityType;
  entityId: string;
  title: string;
}) {
  const revisions = useQuery({
    queryKey: queryKeys.revisions(entityType, entityId),
    queryFn: () => listClinicalRevisions(entityType, entityId),
  });

  return (
    <div className="mt-5">
      <h3 className="mb-2 text-sm font-semibold text-clinical-text">{title}</h3>
      {revisions.isError ? (
        <div
          role="alert"
          className="grid justify-items-start gap-2 text-sm text-clinical-danger-ink"
        >
          Não foi possível carregar o histórico deste registro.
          <Button variant="secondary" size="sm" onClick={() => void revisions.refetch()}>
            Tentar novamente
          </Button>
        </div>
      ) : revisions.isLoading ? (
        <div className="grid gap-2">
          <output className="sr-only">Carregando revisões...</output>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : revisions.data?.revisions.length ? (
        <div className="grid gap-2">
          {revisions.data.revisions.map((revision) => (
            <RevisionDetails key={revision.id} revision={revision} />
          ))}
        </div>
      ) : (
        <EmptyState>Nenhuma revisão registrada para este item.</EmptyState>
      )}
    </div>
  );
}

function RevisionDetails({ revision }: { revision: ClinicalRevision }) {
  const { previousSnapshot, nextSnapshot } = revision;
  const fields = buildRevisionDiff(previousSnapshot, nextSnapshot);
  const changedFields = fields.filter((field) => field.changed);
  const unchangedCount = fields.length - changedFields.length;

  return (
    <details className="min-w-0 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3">
      <summary className="cursor-pointer rounded-sm text-sm font-medium text-clinical-text break-words [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-clinical-primary">
        {formatDateTime(revision.createdAt)} · {revision.reason}
        {revision.conflictStatus === "pending-review" ? " · Aguardando conferência" : null}
      </summary>
      <div className="mt-3 grid gap-3">
        {changedFields.length ? (
          <ul className="grid gap-3">
            {changedFields.map((field) => (
              <li key={field.key} className="min-w-0">
                <h4 className="mb-1 text-sm font-semibold text-clinical-text">{field.label}</h4>
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div className="min-w-0 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-2 text-clinical-danger-ink">
                    <dt className="text-xs font-semibold">Antes</dt>
                    <dd className="mt-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {field.before}
                    </dd>
                  </div>
                  <div className="min-w-0 rounded-md border border-clinical-success/35 bg-clinical-success-surface p-2 text-clinical-success-ink">
                    <dt className="text-xs font-semibold">Depois</dt>
                    <dd className="mt-1 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {field.after}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-clinical-muted">Nenhum campo clínico alterado.</p>
        )}
        {unchangedCount > 0 ? (
          <p className="text-xs text-clinical-muted">
            {unchangedCount === 1
              ? "1 campo sem alteração"
              : `${unchangedCount} campos sem alteração`}
          </p>
        ) : null}
        <details className="min-w-0 text-xs text-clinical-muted">
          <summary className="w-fit cursor-pointer underline underline-offset-2">
            Ver dados técnicos (JSON)
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <SnapshotBlock title="Antes" value={previousSnapshot} />
            <SnapshotBlock title="Depois" value={nextSnapshot} />
          </div>
        </details>
      </div>
    </details>
  );
}

function SnapshotBlock({ title, value }: { title: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <div className="font-medium">{title}</div>
      <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-clinical-surface p-2 text-clinical-text">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
