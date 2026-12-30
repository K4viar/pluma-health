import { keyedContent } from "../../list-content";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { carePlanViewSchema } from "@pluma/contracts/clinical/care-plan";
import { returnReviewSchema } from "@pluma/contracts/clinical/return-review";
import {
  careCommand,
  careDraft,
  careFields,
  careKindLabel,
  courseSourceOptions,
  careStatuses,
  careStatusLabel,
  returnSections,
  type CareDraft,
  type CareKind,
} from "@pluma/client-runtime/care-plan";
import { Action, ActionRow, Field, Message, Section, SelectField } from "../../ui";
import { useClinicalAlert } from "../../clinical-alert";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { Row } from "../controls";
import { DateField } from "../../date-field";
import { Skeleton } from "../../skeleton";
import { View } from "react-native";
import type { PatientPanelProps } from "./types";

function rowDetail(row: {
  status: Parameters<typeof careStatusLabel>[0];
  course?: { purpose?: string | null; plan?: string | null } | null;
}): string | undefined {
  const course = row.course ? row.course : null;
  const parts = [
    careStatusLabel(row.status),
    course ? course.purpose : null,
    course ? course.plan : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return parts ? parts : undefined;
}

export function CarePlanPanel({ props }: { props: PatientPanelProps }) {
  const { hub, patient, canWrite } = props;
  const queries = useQueryClient();
  const epoch = hub.http.accessEpoch();
  const key = ["chart", patient.id, "extended", "care-plan", epoch];
  const path = "/api/patients/" + encodeURIComponent(patient.id) + "/care-plan";
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => hub.request(path, carePlanViewSchema),
  });
  const [draft, setDraft] = useState<CareDraft | null>(null);
  const showAlert = useClinicalAlert();
  const success = useSuccessNotice();
  const safety = useQuery({
    queryKey: ["chart", patient.id, "safety"],
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
    enabled: draft?.kind === "intervention",
  });
  const save = useMutation({
    mutationFn: (d: CareDraft) =>
      hub.request(path, carePlanViewSchema, { method: "POST", body: careCommand(d) }),
    onSuccess: async () => {
      if (hub.http.accessEpoch() !== epoch) return;
      await queries.invalidateQueries({ queryKey: ["chart", patient.id] });
      setDraft(null);
      success.show("Plano longitudinal salvo");
    },
    onError: () => queries.invalidateQueries({ queryKey: key }),
  });
  function edit(kind: CareKind, id: string | null) {
    if (data && !data.conflicted && !save.isPending) {
      save.reset();
      setDraft(careDraft(data, kind, id, () => hub.newRequestId()));
    }
  }
  const stale = draft && data && draft.expectedProfileHead !== data.profileHead;
  const problemOptions: readonly (readonly [string, string])[] = [
    ["", "Sem vínculo"],
    ...(safety.data ? safety.data.entries : [])
      .filter((e) => e.category === "problem" && !e.conflicted)
      .map((e) => [e.id, e.label] as const),
  ];
  return (
    <Section title="Plano longitudinal">
      {error ? (
        <Message error>{error.message}</Message>
      ) : !data ? (
        <Skeleton format="list" rows={3} />
      ) : data.conflicted ? (
        <Message error>Há versões divergentes do plano.</Message>
      ) : (
        <>
          {(["goal", "intervention"] as const).map((kind) => (
            <View key={kind}>
              <Message>{kind === "goal" ? "Metas de cuidado" : "Intervenções"}</Message>
              {(kind === "goal" ? data.goals : data.interventions).length === 0 && (
                <Message muted>
                  {kind === "goal"
                    ? "Nenhuma meta de cuidado registrada."
                    : "Nenhuma intervenção registrada."}
                </Message>
              )}
              {(kind === "goal" ? data.goals : data.interventions).map((row, index, rows) => (
                <Row
                  key={row.id}
                  title={row.title}
                  detail={rowDetail(row)}
                  last={index === rows.length - 1}
                  accessibilityLabel={
                    canWrite
                      ? "Revisar " + careKindLabel(kind).toLowerCase() + " " + row.title
                      : undefined
                  }
                  onPress={
                    canWrite && !draft && !save.isPending ? () => edit(kind, row.id) : undefined
                  }
                />
              ))}
              {canWrite && (
                <Action
                  secondary
                  label={"Adicionar " + careKindLabel(kind).toLowerCase()}
                  disabled={!!draft || save.isPending}
                  onPress={() => edit(kind, null)}
                />
              )}
            </View>
          ))}
          {draft && canWrite && (
            <>
              {careFields.map(([k, label, maxLength]) =>
                ["start", "end", "target"].includes(k) ? (
                  <DateField
                    key={k}
                    label={label}
                    value={draft[k]}
                    disabled={save.isPending}
                    onChangeText={(v) => setDraft({ ...draft, [k]: v })}
                  />
                ) : (
                  <Field
                    key={k}
                    label={label}
                    maxLength={maxLength}
                    value={draft[k]}
                    editable={!save.isPending}
                    onChangeText={(v) => setDraft({ ...draft, [k]: v })}
                  />
                ),
              )}
              <SelectField
                disabled={save.isPending}
                label="Situação"
                value={draft.status}
                options={careStatuses[draft.kind].map((s) => [s, careStatusLabel(s)] as const)}
                onChange={(status) => setDraft({ ...draft, status })}
              />
              <SelectField
                disabled={save.isPending}
                label="Origem da revisão"
                value={draft.source.kind === "manual" ? draft.source.basis : "encounter"}
                options={
                  draft.source.kind === "manual"
                    ? courseSourceOptions
                    : [["encounter", "Atendimento vinculado"], ...courseSourceOptions]
                }
                onChange={(v) => {
                  const selected = courseSourceOptions.find(([basis]) => basis === v);
                  if (selected)
                    setDraft({ ...draft, source: { kind: "manual", basis: selected[0] } });
                }}
              />
              {draft.kind === "intervention" && (
                <SelectField
                  disabled={save.isPending}
                  label="Meta vinculada"
                  value={draft.goalId ?? ""}
                  options={[
                    ["", "Sem vínculo"],
                    ...data.goals.map((g) => [g.id, g.title] as const),
                  ]}
                  onChange={(v) => setDraft({ ...draft, goalId: v || null })}
                />
              )}
              {draft.kind === "intervention" && (
                <>
                  <SelectField
                    label="Problema vinculado"
                    disabled={save.isPending || !safety.data || !!safety.error}
                    value={draft.problemId ?? ""}
                    options={problemOptions}
                    onChange={(v) => setDraft({ ...draft, problemId: v || null })}
                  />
                  {safety.error && <Message error>{safety.error.message}</Message>}
                </>
              )}
              {stale && (
                <Message error>
                  O plano mudou. Confira a versão atual antes de tentar novamente.
                </Message>
              )}
              {save.error && <Message error>{save.error.message}</Message>}
              <ActionRow>
                <Action
                  label={save.isPending ? "Salvando alteração…" : "Confirmar alteração"}
                  loading={save.isPending}
                  disabled={!!stale || save.isPending}
                  onPress={() => save.mutate(draft)}
                />
                <Action
                  label="Descartar edição"
                  variant="secondary"
                  disabled={save.isPending}
                  onPress={() =>
                    showAlert("Descartar edição", "As alterações não salvas serão perdidas.", [
                      { text: "Continuar editando", style: "cancel" },
                      {
                        text: "Descartar edição",
                        style: "destructive",
                        onPress: () => setDraft(null),
                      },
                    ])
                  }
                />
              </ActionRow>
            </>
          )}
          <FeedbackSlot success={success.notice} />
        </>
      )}
    </Section>
  );
}
export function readReturnReview(
  hub: PatientPanelProps["hub"],
  patientId: string,
  consultationId: string,
) {
  return hub.request(
    "/api/patients/" +
      encodeURIComponent(patientId) +
      "/return-review?consultationId=" +
      encodeURIComponent(consultationId),
    returnReviewSchema,
  );
}
export function ReturnReviewPanel({
  props,
  consultationId,
}: {
  props: PatientPanelProps;
  consultationId: string;
}) {
  const { hub, patient } = props;
  const [expanded, setExpanded] = useState(false);
  const review = useQuery({
    queryKey: ["chart", patient.id, "return-review", consultationId, hub.http.accessEpoch()],
    queryFn: () => readReturnReview(hub, patient.id, consultationId),
    enabled: expanded,
  });
  return (
    <Section title="Desde o último atendimento concluído">
      <Action
        secondary
        label={expanded ? "Ocultar comparação" : "Ver comparação"}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded &&
        (review.error ? (
          <Message error>{review.error.message}</Message>
        ) : review.data ? (
          returnSections(review.data).map((section) => (
            <View key={section.title}>
              <Message>{section.title}</Message>
              {section.rows.length ? (
                keyedContent(section.rows).map(({ value, key }) => (
                  <Message key={key}>{value}</Message>
                ))
              ) : (
                <Message>Nenhum registro.</Message>
              )}
            </View>
          ))
        ) : (
          <Skeleton format="list" rows={2} />
        ))}
    </Section>
  );
}
