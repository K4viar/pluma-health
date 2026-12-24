import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { readClosedPrivateDrafts } from "@pluma/client-runtime/operations";
import type { Consultation } from "@pluma/contracts/consultation";
import { getEncounterDraft, getClinicalFormDraft, getSession, queryKeys } from "../../lib/api";
import { getAccessEpoch } from "../../lib/access-scope";
import { Button } from "../../components/ui/primitives";

export function ClosedPrivateDrafts({ encounter }: { encounter: Consultation }) {
  const [open, setOpen] = useState(false);
  const epoch = getAccessEpoch();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const actor = session.data?.user?.id;
  const drafts = useQuery({
    queryKey: [...queryKeys.encounterDraft(encounter.id), "closed-readonly", actor],
    enabled: open && !!actor && epoch !== null,
    queryFn: () => {
      if (!actor) throw new Error("Sessão indisponível.");
      return readClosedPrivateDrafts(
        { getClinicalFormDraft, getEncounterDraft },
        encounter,
        actor,
        () => epoch !== null && epoch === getAccessEpoch(),
      );
    },
  });
  return (
    <section className="my-3 print:hidden">
      <Button variant="secondary" onClick={() => setOpen(!open)}>
        {open ? "Ocultar meus rascunhos privados" : "Consultar meus rascunhos privados"}
      </Button>
      {open && (
        <div>
          <p>
            Somente leitura. Estes rascunhos não fazem parte do registro concluído e não foram
            emitidos.
          </p>
          {drafts.isPending ? (
            <p>Carregando…</p>
          ) : drafts.error ? (
            <p role="alert">Não foi possível recuperar os rascunhos desta sessão.</p>
          ) : !drafts.data?.length ? (
            <p>Nenhum rascunho privado seu neste atendimento.</p>
          ) : (
            drafts.data.map((item) => (
              <div key={item.title}>
                <strong>{item.title}</strong>
                <pre className="whitespace-pre-wrap break-words">{item.text}</pre>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
