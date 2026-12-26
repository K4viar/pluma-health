import { useLayoutEffect, useState, useRef } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import type { Consultation } from "@pluma/contracts/consultation";
import { clinicalDraftChoice, reviewedReturnText } from "@pluma/client-runtime/template-sections";
import { formatDateTime } from "@pluma/shared/patient-display";
import { Action, Section, Message, SelectField } from "../../ui";
import type { Hub } from "../../hub";
import { readReturnReview } from "./care-plan-panel";

export function ReturnPlanCopy({
  hub,
  patientId,
  consultationId,
  plan,
  onApply,
  disabled,
}: {
  hub: Hub;
  patientId: string;
  consultationId: string;
  plan: string;
  onApply: (text: string) => void;
  disabled: boolean;
}) {
  const epoch = hub.http.accessEpoch(),
    scope = JSON.stringify([epoch, patientId, consultationId, plan, disabled]);
  const [open, setOpen] = useState(false),
    live = useRef<string | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      live.current = null;
    };
  }, [scope]);
  const read = () => readReturnReview(hub, patientId, consultationId);
  const q = useQuery({
    queryKey: ["chart", patientId, "return-review", consultationId, epoch],
    queryFn: read,
    enabled: open && !disabled,
  });
  const apply = useMutation({
    mutationFn: async () => {
      if (!q.data || !open || disabled) throw new Error("Confira o plano anterior.");
      const text = reviewedReturnText(q.data, await read(), patientId, consultationId);
      if (live.current !== scope || epoch === null || hub.http.accessEpoch() !== epoch)
        throw new Error("O rascunho mudou. Confira novamente.");
      const next = [plan.trimEnd(), text].filter(Boolean).join("\n");
      if (next.length > 4000)
        throw new Error(
          "A conduta ficaria acima de 4.000 caracteres. Edite o rascunho antes de copiar.",
        );
      onApply(next);
      setOpen(false);
    },
  });
  return !open ? (
    <Action
      secondary
      label="Consultar conduta anterior"
      disabled={disabled}
      onPress={() => setOpen(true)}
    />
  ) : (
    <Section title="Conduta anterior">
      {q.error ? (
        <Message error>{q.error.message}</Message>
      ) : q.data?.previous?.plan.trim() ? (
        <>
          <Message>
            {formatDateTime(q.data.previous.completedAt)} · {q.data.previous.plan}
          </Message>
          <Action
            label={apply.isPending ? "Acrescentando…" : "Acrescentar ao rascunho"}
            loading={apply.isPending}
            disabled={disabled || q.isFetching || apply.isPending}
            onPress={() => apply.mutate()}
          />
        </>
      ) : (
        <Message>{q.isPending ? "Consultando…" : "Nenhuma conduta anterior registrada."}</Message>
      )}
      {apply.error && <Message error>{apply.error.message}</Message>}
      <Action label="Fechar" secondary disabled={apply.isPending} onPress={() => setOpen(false)} />
    </Section>
  );
}

export function ClinicalDraftShortcut({
  hub,
  encounter,
  assessment,
  plan,
  change,
  disabled,
}: {
  hub: Hub;
  encounter: Consultation;
  assessment: string;
  plan: string;
  change: (field: "plan" | "assessment", text: string) => void;
  disabled: boolean;
}) {
  const epoch = hub.http.accessEpoch(),
    scope = JSON.stringify([epoch, encounter.id, encounter.updatedAt, assessment, plan, disabled]);
  const live = useRef<string | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => {
      live.current = null;
    };
  }, [scope]);
  const q = useQuery({
    queryKey: ["library", "note-templates", epoch],
    queryFn: () =>
      hub.request(
        "/api/library/templates",
        Schema.Struct({ templates: Schema.Array(documentTemplateSchema) }),
      ),
    enabled: !disabled,
  });
  const choices = (q.data?.templates ?? []).flatMap(
    (t) => clinicalDraftChoice(t, encounter.visitType) ?? [],
  );
  const [selected, setSelected] = useState("");
  const item = choices.find((c) => c.revision === selected);
  const add = useMutation({
    mutationFn: async () => {
      if (!item || disabled) throw new Error("Escolha e confira o modelo.");
      const current = await hub.request(
        "/api/library/templates/" + item.id,
        Schema.Struct({ template: documentTemplateSchema }),
      );
      if (
        live.current !== scope ||
        hub.http.accessEpoch() !== epoch ||
        epoch === null ||
        current.template.contentRevision !== item.revision
      )
        throw new Error("O modelo ou o rascunho mudou. Confira novamente.");
      const value = [item.field === "plan" ? plan : assessment, item.text]
        .filter(Boolean)
        .join("\n");
      if (value.length > 4000) throw new Error("O campo excederia 4.000 caracteres.");
      change(item.field, value);
      setSelected("");
    },
  });
  return choices.length ? (
    <Section title="Atalhos clínicos">
      <SelectField
        label="Atalho para avaliação ou conduta"
        disabled={add.isPending}
        value={item?.revision ?? ""}
        options={[
          ["", "Escolher modelo"],
          ...choices.map(
            (c) => [c.revision, [c.shortcut, c.title].filter(Boolean).join(" · ")] as const,
          ),
        ]}
        onChange={setSelected}
      />
      {item && (
        <>
          <Message>{item.text}</Message>
          <Action
            label={item.field === "plan" ? "Acrescentar à conduta" : "Acrescentar à avaliação"}
            disabled={disabled || add.isPending}
            onPress={() => add.mutate()}
          />
        </>
      )}
      {add.error && <Message error>{add.error.message}</Message>}
    </Section>
  ) : null;
}
