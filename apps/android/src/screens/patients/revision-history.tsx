import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ClinicalRevision } from "@pluma/contracts/revision";
import { documentRevisionIdentity } from "@pluma/client-runtime/document-revision";
import { formatDateTime } from "@pluma/shared/patient-display";
import type { Hub } from "../../hub";
import { Action, Message, Section } from "../../ui";
import { Skeleton } from "../../skeleton";
import { snapshotChanges } from "../../humanize-value";

/** Shared historical snapshots. Expansion is local to the selected record. */
export function RevisionEntries({ revisions }: { revisions: readonly ClinicalRevision[] }) {
  const [expanded, setExpanded] = useState<string>();
  const [technical, setTechnical] = useState<string>();
  return (
    <>
      {revisions.length === 0 && <Message>Nenhuma revisão disponível.</Message>}
      {revisions.map((item) => {
        const identity = expanded === item.id ? documentRevisionIdentity(item) : null;
        return (
          <Section key={item.id}>
            <Message>
              {formatDateTime(item.createdAt) + " · " + item.reason}
              {item.conflictStatus === "pending-review" ? " · Aguardando conferência" : null}
            </Message>
            <Action
              label={expanded === item.id ? "Ocultar revisão" : "Ver antes e depois"}
              secondary
              onPress={() => setExpanded(expanded === item.id ? undefined : item.id)}
            />
            {expanded === item.id && (
              <>
                {identity && (
                  <>
                    <Message>
                      {identity.kind === "reviewed"
                        ? "Autor da revisão registrada: " +
                          identity.issuer +
                          (identity.identityComplete
                            ? " (identificação profissional autodeclarada)."
                            : " (identificação formal incompleta; registro interno).")
                        : "Sem autoria documental estruturada confirmada nesta revisão."}
                    </Message>
                    {identity.kind === "reviewed" && (
                      <Message>{"Origem: " + identity.origin}</Message>
                    )}
                  </>
                )}
                {snapshotChanges(item.previousSnapshot, item.nextSnapshot).map((change) => (
                  <Message key={change.key}>
                    {`${change.key}: ${change.before} → ${change.after}`}
                  </Message>
                ))}
                <Action
                  label={
                    technical === item.id
                      ? "Ocultar detalhes técnicos da revisão"
                      : "Detalhes técnicos da revisão"
                  }
                  secondary
                  onPress={() => setTechnical(technical === item.id ? undefined : item.id)}
                />
                {technical === item.id && (
                  <>
                    {identity && (
                      <Message>
                        {"Ator registrado: " + (identity.actorUserId ?? "Não registrado")}
                      </Message>
                    )}
                    {identity?.sourceHead && (
                      <Message>{"Revisão exata: " + identity.sourceHead}</Message>
                    )}
                    <Message>{"Antes\n" + JSON.stringify(item.previousSnapshot, null, 2)}</Message>
                    <Message>{"Depois\n" + JSON.stringify(item.nextSnapshot, null, 2)}</Message>
                  </>
                )}
              </>
            )}
          </Section>
        );
      })}
    </>
  );
}

/** Mount only for the one explicitly selected document. */
export function SelectedDocumentRevisionHistory({
  hub,
  patientId,
  documentId,
  sourceHead,
}: {
  hub: Hub;
  patientId: string;
  documentId: string;
  sourceHead?: string | undefined;
}) {
  const history = useQuery({
    queryKey: [
      "chart",
      patientId,
      "revisions",
      "encounterDocument",
      documentId,
      sourceHead ?? null,
    ],
    queryFn: () => hub.records.listClinicalRevisions("encounterDocument", documentId),
  });
  return (
    <Section title="Histórico do documento">
      <Action
        label="Atualizar histórico"
        secondary
        disabled={history.isFetching}
        onPress={() => void history.refetch()}
      />
      {history.isPending ? (
        <Skeleton format="list" rows={2} />
      ) : history.error ? (
        <Message error>{history.error.message}</Message>
      ) : (
        history.data && (
          <RevisionEntries key={sourceHead ?? documentId} revisions={history.data.revisions} />
        )
      )}
    </Section>
  );
}
