import { useState } from "react";
import { documentRevisionIdentity } from "@pluma/client-runtime/document-revision";
import { useQuery } from "@tanstack/react-query";
import type { ClinicalRevision, RevisionEntityType } from "@pluma/contracts/revision";
import { Skeleton } from "@pluma/ui";
import { Button, EmptyState } from "../../components/ui/primitives";
import { listClinicalRevisions, queryKeys } from "../../lib/api";
import { buildRevisionDiff } from "../../lib/revision-diff";
import { formatDateTime } from "./helpers";

export function RevisionHistory({
  entityType,
  entityId,
  title,
  sourceHead,
}: {
  entityType: RevisionEntityType;
  entityId: string;
  title: string;
  sourceHead?: string | undefined;
}) {
  const revisions = useQuery({
    queryKey: [...queryKeys.revisions(entityType, entityId), ...(sourceHead ? [sourceHead] : [])],
    queryFn: () => listClinicalRevisions(entityType, entityId),
  });

  return (
    <div className="mt-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-clinical-text">{title}</h3>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={revisions.isFetching}
          onClick={() => void revisions.refetch()}
        >
          Atualizar histórico
        </Button>
      </div>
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

/** Only the selected document mounts a history query, and only on explicit opening. */
export function SelectedDocumentRevisionHistory({
  documentId,
  sourceHead,
}: {
  documentId: string;
  sourceHead?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Fechar histórico de revisões" : "Ver histórico de revisões"}
      </Button>
      {open && (
        <RevisionHistory
          entityType="encounterDocument"
          entityId={documentId}
          title="Histórico do documento"
          sourceHead={sourceHead}
        />
      )}
    </div>
  );
}
export function RevisionDetails({ revision }: { revision: ClinicalRevision }) {
  const [expanded, setExpanded] = useState(false);
  const { previousSnapshot, nextSnapshot } = revision;
  const identity = expanded ? documentRevisionIdentity(revision) : null;
  const fields = expanded ? buildRevisionDiff(previousSnapshot, nextSnapshot) : [];
  const changedFields = fields.filter((field) => field.changed);
  const unchangedCount = fields.length - changedFields.length;

  return (
    <details
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className="min-w-0 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
    >
      <summary className="cursor-pointer rounded-sm text-sm font-medium text-clinical-text break-words [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-clinical-primary">
        {formatDateTime(revision.createdAt)} · {revision.reason}
        {revision.conflictStatus === "pending-review" ? " · Aguardando conferência" : null}
      </summary>
      {expanded && (
        <div className="mt-3 grid gap-3">
          {identity && (
            <div className="grid gap-1 text-xs text-clinical-muted">
              {identity.kind === "reviewed" ? (
                <>
                  <p>
                    Autor da revisão registrada: {identity.issuer}
                    {identity.identityComplete
                      ? " (identificação profissional autodeclarada)."
                      : " (identificação formal incompleta; registro interno)."}
                  </p>
                  <p>Origem: {identity.origin}</p>
                </>
              ) : (
                <p>Sem autoria documental estruturada confirmada nesta revisão.</p>
              )}
              <p>Ator registrado: {identity.actorUserId ?? "Não registrado"}</p>
              {identity.sourceHead && (
                <p className="break-all">
                  Revisão exata: <code>{identity.sourceHead}</code>
                </p>
              )}
            </div>
          )}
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
      )}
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
