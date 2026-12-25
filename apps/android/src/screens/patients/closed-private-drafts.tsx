import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { readClosedPrivateDrafts } from "@pluma/client-runtime/operations";
import type { Consultation } from "@pluma/contracts/consultation";
import type { PatientPanelProps } from "./types";
import { Action, Message, Section } from "../../ui";
import { Skeleton } from "../../skeleton";

export function ClosedPrivateDrafts({
  props,
  encounter,
}: {
  props: PatientPanelProps;
  encounter: Consultation;
}) {
  const [open, setOpen] = useState(false);
  const { hub, user } = props;
  const epoch = hub.http.accessEpoch();
  const drafts = useQuery({
    queryKey: ["closed-private-drafts", epoch, user.id, encounter.patientId, encounter.id],
    enabled: open && epoch !== null,
    queryFn: () =>
      readClosedPrivateDrafts(
        hub.consultations,
        encounter,
        user.id,
        () => epoch !== null && epoch === hub.http.accessEpoch(),
      ),
  });
  return (
    <Section>
      <Action
        secondary
        label={open ? "Ocultar meus rascunhos privados" : "Consultar meus rascunhos privados"}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <>
          <Message>
            Somente leitura. Estes rascunhos não fazem parte do registro concluído e não foram
            emitidos.
          </Message>
          {drafts.isPending ? (
            <Skeleton format="list" rows={2} />
          ) : drafts.error ? (
            <Message error>Não foi possível recuperar os rascunhos desta sessão.</Message>
          ) : !drafts.data?.length ? (
            <Message>Nenhum rascunho privado seu neste atendimento.</Message>
          ) : (
            drafts.data.map((item) => (
              <Section key={item.title} title={item.title}>
                <Message>{item.text}</Message>
              </Section>
            ))
          )}
        </>
      )}
    </Section>
  );
}
