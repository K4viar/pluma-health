import type { PartialScoreCard } from "@pluma/contracts/medcalc/extraction";
import { MedCalcCalculator } from "@pluma/contracts/medcalc/http";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { reviewScoreInputs } from "@pluma/medcalc-core/calculator-fields";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import type { Hub } from "../../hub";
import { Action, Message } from "../../ui";
import { Skeleton } from "../../skeleton";
import { Control } from "../medcalc";
import { calculatorEngine } from "../medcalc/engine";
import { buildInput, compileScoreForm, removeBranch, type Draft } from "../medcalc/form";

const readAnswers = Schema.decodeUnknownSync(Schema.Record(Schema.String, jsonValueSchema));
const readResult = Schema.decodeUnknownSync(
  Schema.Struct({
    interpretation: Schema.Struct({ summary: Schema.NonEmptyString }),
  }),
);

export function ScoreCompletion({
  card,
  hub,
  disabled,
  onApprove,
}: {
  card: PartialScoreCard;
  hub: Hub;
  disabled: boolean;
  onApprove: (fields: PartialScoreCard["fields"]) => void;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const descriptor = useQuery({
    queryKey: ["medcalc", hub.origin, "score-form", card.calculatorId, card.calculatorVersion],
    queryFn: async ({ signal }) => {
      const { calculator } = await hub.request(
        `/api/medcalc/calculators/${encodeURIComponent(card.calculatorId)}`,
        MedCalcCalculator,
        { signal },
      );
      if (
        calculator.id !== card.calculatorId ||
        calculator.clinicalVersion !== card.calculatorVersion
      )
        throw new Error("A calculadora mudou. Gere uma nova proposta.");
      return {
        schema: calculator.inputSchema,
        form: compileScoreForm(calculator.inputSchema, calculator.id),
      };
    },
  });
  const form = descriptor.data?.form;
  const encoded = form && buildInput(form, draft);
  const answered = new Set(Object.keys(draft).map((path) => path.split("/")[1]));
  const hasAnsweredFormatErrors = Object.keys(encoded?.errors ?? {}).some((path) => {
    const fieldId = path.split("/")[1];
    return fieldId !== undefined && answered.has(fieldId);
  });
  const answers = Object.fromEntries(
    Object.entries(encoded?.candidate ?? {}).filter(([id]) => answered.has(id)),
  );
  const review =
    descriptor.data && reviewScoreInputs(card, descriptor.data.schema, readAnswers(answers));
  const evaluation = useMutation({
    mutationFn: async () => {
      if (hasAnsweredFormatErrors)
        throw new Error("Corrija os campos com formato inválido antes de calcular.");
      if (!review || review.conflicts.length)
        throw new Error("Informe apenas uma das medidas alternativas (ex.: FC ou RR, não ambos).");
      if (review.missing.length) throw new Error("Preencha os campos pendentes.");
      const result = await calculatorEngine(hub).evaluate(
        card.calculatorId,
        review.values,
        new AbortController().signal,
        card.calculatorVersion,
      );
      if (!result.ok) throw new Error(result.reason);
      if (result.clinicalVersion !== card.calculatorVersion)
        throw new Error("A calculadora mudou. Gere uma nova proposta.");
      const display = [result.value.score, result.value.totalScore, result.value.value].find(
        (value): value is number | string => typeof value === "number" || typeof value === "string",
      );
      return {
        display:
          display === undefined
            ? undefined
            : [String(display), typeof result.value.unit === "string" ? result.value.unit : ""]
                .filter(Boolean)
                .join(" "),
        draft,
        fields: review.fields,
        summary: readResult(result.value).interpretation.summary,
      };
    },
  });
  if (descriptor.error) return <Message error>{descriptor.error.message}</Message>;
  if (!form || form.kind !== "object" || !review) return <Skeleton format="detail" />;
  const reviewed = evaluation.data?.draft === draft ? evaluation.data : undefined;
  return (
    <>
      {card.interimUnavailable && (
        <Message error>
          Avaliação parcial indisponível. Nenhum total calculado. Revise a segurança clínica
          diretamente.
        </Message>
      )}
      {card.interimInterpretation && (
        <>
          <Message strong>Avaliação parcial — sem escore total</Message>
          <Message>{card.interimInterpretation.summary}</Message>
          {card.interimInterpretation.warnings?.map((w) => (
            <Message key={w.message}>{w.message}</Message>
          ))}
        </>
      )}
      <Control
        node={{
          ...form,
          fields: form.fields
            .filter(({ name }) => review.editable.includes(name))
            .map(({ name, node }) => ({
              name,
              node: { ...node, required: review.missing.includes(name) },
            })),
        }}
        path=""
        draft={draft}
        change={(path, value, clear) => {
          evaluation.reset();
          setDraft((previous) => {
            const next = clear === undefined ? { ...previous } : removeBranch(previous, clear);
            if (value === undefined || value === "") delete next[path];
            else next[path] = value;
            return next;
          });
        }}
        errors={encoded?.errors ?? {}}
        instrumentId={card.calculatorId}
      />
      {review.conflicts.length > 0 && (
        <Message error>
          Informe apenas uma das medidas alternativas (ex.: FC ou RR, não ambos).
        </Message>
      )}
      {reviewed ? (
        <>
          {reviewed.display && <Message>{reviewed.display}</Message>}
          <Message>{reviewed.summary}</Message>
          <Action
            label="Confirmar aprovação do escore"
            disabled={disabled}
            onPress={() => onApprove(reviewed.fields)}
          />
        </>
      ) : (
        <Action
          label={evaluation.isPending ? "Calculando…" : "Calcular para revisão"}
          loading={evaluation.isPending}
          secondary
          disabled={
            disabled ||
            evaluation.isPending ||
            hasAnsweredFormatErrors ||
            review.missing.length > 0 ||
            review.conflicts.length > 0
          }
          onPress={() => evaluation.mutate()}
        />
      )}
      {evaluation.error && <Message error>{evaluation.error.message}</Message>}
    </>
  );
}
