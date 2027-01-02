import type { OverviewOrigin } from "@pluma/contracts/ai/assistant";
import { RevisionEntries } from "./revision-history";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  patientOverviewSummarySchema,
  patientOverviewVersionSchema,
} from "@pluma/contracts/ai/assistant";
import { Action, Message, Section } from "../../ui";
import type { PatientPanelProps } from "./types";

function SourceVersion({
  hub,
  patient,
  source,
}: {
  hub: PatientPanelProps["hub"];
  patient: string;
  source: OverviewOrigin;
}) {
  const [open, setOpen] = useState(false),
    kind = source.kind === "patientExtended" ? "patientCarePlan" : source.kind;
  const revisions = useQuery({
    queryKey: [
      "chart",
      patient,
      "revisions",
      kind,
      source.sourceId,
      source.sourceHead,
      hub.http.accessEpoch(),
    ],
    queryFn: () => hub.records.listClinicalRevisions(kind, source.sourceId),
    enabled: open,
  });
  const exact = revisions.data?.revisions.filter(
    (r) =>
      r.patientId === patient &&
      r.entityType === kind &&
      r.entityId === source.sourceId &&
      r.sourceHead === source.sourceHead,
  );
  return (
    <>
      <Action
        secondary
        label={open ? "Fechar versão citada" : "Ver versão citada"}
        onPress={() => setOpen(!open)}
      />
      {open &&
        (revisions.error ? (
          <>
            <Message error>Não foi possível carregar a versão citada.</Message>
            <Action secondary label="Tentar novamente" onPress={() => void revisions.refetch()} />
          </>
        ) : revisions.isFetching ? (
          <Message activity="load">Carregando versão…</Message>
        ) : exact?.length ? (
          <RevisionEntries revisions={exact} />
        ) : (
          <Message>Versão exata indisponível no histórico consultável.</Message>
        ))}
    </>
  );
}

export function LongitudinalSelection({ hub, patient }: PatientPanelProps) {
  const cache = useQueryClient(),
    [requested, setRequested] = useState(false),
    epoch = hub.http.accessEpoch();
  const path = "/api/assistant/patients/" + encodeURIComponent(patient.id);
  const version = useQuery({
    queryKey: ["chart", patient.id, "overview-version", epoch],
    queryFn: ({ signal }) =>
      hub.request(path + "/overview-version", patientOverviewVersionSchema, { signal }),
    enabled: requested,
    retry: false,
  });
  const key = ["overview-selection", epoch, patient.id];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      hub.request(path + "/overview-summary", patientOverviewSummarySchema, {
        method: "POST",
        signal,
        timeoutMs: 135_000,
        disconnectOnTimeout: false,
      }),
    enabled: false,
    retry: false,
  });
  const data =
    requested &&
    !query.isError &&
    !query.isFetching &&
    !version.isFetching &&
    version.isSuccess &&
    query.data?.snapshot === version.data.snapshot
      ? query.data
      : undefined;
  return (
    <Section title="Síntese longitudinal por IA">
      {query.isFetching ? (
        <Action
          secondary
          label="Cancelar geração"
          onPress={() => void cache.cancelQueries({ queryKey: key, exact: true })}
        />
      ) : (
        <Action
          label="Gerar síntese"
          onPress={() => {
            setRequested(true);
            void version.refetch();
            void query.refetch();
          }}
        />
      )}
      {version.error && <Message error>{version.error.message}</Message>}
      {query.error && <Message error>{query.error.message}</Message>}
      {query.data &&
        !data &&
        !query.isFetching &&
        !version.isFetching &&
        !query.isError &&
        !version.isError && <Message>Os registros foram alterados. Gere uma nova síntese.</Message>}
      {data && (
        <>
          <Message>
            {data.includedSources} fontes consultadas · {data.omittedSources} fora do recorte. A
            síntese não altera o prontuário.
          </Message>
          {!data.items.length && <Message>Nenhum registro selecionado.</Message>}
          {data.items.map((item) => (
            <Section
              key={JSON.stringify([item.origin, item.text])}
              title={item.citations[0]?.title ?? "Registro selecionado"}
            >
              <Message>
                {item.origin ? (item.citations[0]?.excerpt ?? item.text) : item.text}
              </Message>
              {item.origin && <SourceVersion hub={hub} patient={patient.id} source={item.origin} />}
            </Section>
          ))}
          {data.followUps?.map((f) => (
            <Section key={f.origin.rowId ?? f.origin.sourceId} title={f.status}>
              <Message>
                {f.title}
                {f.order ? " · item " + (f.order.occurrence + 1) : ""}
              </Message>
              <SourceVersion hub={hub} patient={patient.id} source={f.origin} />
              <Message>{f.due ? "Prazo registrado: " + f.due : "Sem prazo registrado"}</Message>
            </Section>
          ))}
        </>
      )}
    </Section>
  );
}
