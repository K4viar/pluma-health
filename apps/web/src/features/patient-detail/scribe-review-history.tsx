import {
  decisionCounts,
  generationLabel,
  scribeReviewHistory,
} from "@pluma/client-runtime/scribe-review";
import { formatDateTime } from "@pluma/shared/patient-display";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";

export function ScribeReviewHistory({
  patientId,
  encounterId,
}: {
  patientId: string;
  encounterId: string;
}) {
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: queryKeys.reviewedEncounterProposal(encounterId, "scribe-receipts"),
    queryFn: () => clinicalApi.scribeReceipts(encounterId),
    enabled: open,
  });
  const rows = history.isSuccess ? scribeReviewHistory(history.data, patientId, encounterId) : [];
  return (
    <details className="my-2 text-sm" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">Histórico de revisão do Scribe</summary>
      {open &&
        (history.isError ? (
          <div role="alert">
            Não foi possível consultar as revisões.{" "}
            <Button size="sm" variant="secondary" onClick={() => void history.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : !history.isSuccess ? (
          <output>Consultando revisões…</output>
        ) : !rows.length ? (
          <p>Nenhuma revisão ou proposta registrada neste atendimento.</p>
        ) : (
          <ul className="divide-y divide-clinical-border">
            {rows.map((row) => (
              <li key={row.id} className="py-2">
                <p>
                  {formatDateTime(row.createdAt)} · {generationLabel(row)}
                </p>
                <p>{row.decision?.status ?? "Geração registrada, sem decisão registrada."}</p>
                {row.decision && <p>{decisionCounts(row.decision)}</p>}
                {row.decision?.recordedAt && (
                  <p>Gravação confirmada em {formatDateTime(row.decision.recordedAt)}.</p>
                )}
              </li>
            ))}
          </ul>
        ))}
    </details>
  );
}
