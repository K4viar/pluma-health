import {
  decisionCounts,
  generationLabel,
  scribeReviewHistory,
} from "@pluma/client-runtime/scribe-review";
import { formatDateTime } from "@pluma/shared/patient-display";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import type { Hub } from "../../hub";
import { Action, Message } from "../../ui";

export function ScribeReviewHistory({
  hub,
  patientId,
  encounterId,
}: {
  hub: Hub;
  patientId: string;
  encounterId: string;
}) {
  const [open, setOpen] = useState(false);
  const epoch = hub.http.accessEpoch();
  const history = useQuery({
    queryKey: ["chart", patientId, "scribe-receipts", encounterId, epoch],
    queryFn: () => hub.clinical.scribeReceipts(encounterId),
    enabled: open && epoch !== null,
  });
  const rows = history.isSuccess ? scribeReviewHistory(history.data, patientId, encounterId) : [];
  return (
    <>
      <Action
        label={open ? "Recolher histórico do Scribe" : "Histórico de revisão do Scribe"}
        secondary
        onPress={() => setOpen(!open)}
      />
      {open &&
        (epoch === null ? (
          <Message>Conecte-se ao prontuário para consultar as revisões.</Message>
        ) : history.isError ? (
          <>
            <Message error>Não foi possível consultar as revisões.</Message>
            <Action secondary label="Tentar novamente" onPress={() => void history.refetch()} />
          </>
        ) : !history.isSuccess ? (
          <Message activity="sync">Consultando revisões…</Message>
        ) : !rows.length ? (
          <Message>Nenhuma revisão ou proposta registrada neste atendimento.</Message>
        ) : (
          rows.map((row) => (
            <Fragment key={row.id}>
              <Message>{formatDateTime(row.createdAt) + " · " + generationLabel(row)}</Message>
              <Message>
                {row.decision?.status ?? "Geração registrada, sem decisão registrada."}
              </Message>
              {row.decision && <Message>{decisionCounts(row.decision)}</Message>}
              {row.decision?.recordedAt && (
                <Message>
                  {"Gravação confirmada em " + formatDateTime(row.decision.recordedAt) + "."}
                </Message>
              )}
            </Fragment>
          ))
        ))}
    </>
  );
}
