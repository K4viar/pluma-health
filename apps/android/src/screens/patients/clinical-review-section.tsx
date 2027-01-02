import {
  clinicalLibraryReviewSchema,
  resolveVersionedLibraryReview,
  type ClinicalLibraryItemKind,
  type ClinicalLibraryReviewStatus,
} from "@pluma/contracts/clinical/library";
import { calculatorRegistry, getCalculator } from "@pluma/medcalc-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Hub } from "../../hub";
import { Skeleton } from "../../skeleton";
import { useTheme } from "../../theme";
import { Action, Badge, Dialog, Divider, Field, Message, Section, SelectField } from "../../ui";
import { DateField } from "../../date-field";
import { Choices } from "../controls";

const calculatorOptions: ReadonlyArray<readonly [string, string]> = [
  ["", "Nenhum cálculo associado"],
  ...[...calculatorRegistry]
    .toSorted((a, b) => a.name.localeCompare(b.name, "pt-BR"))
    .map((entry) => [entry.id, `${entry.name} (v${entry.version})`] as const),
];

const reviewListSchema = Schema.Struct({ reviews: Schema.Array(clinicalLibraryReviewSchema) });
const reviewSingleSchema = Schema.Struct({ review: clinicalLibraryReviewSchema });

const statusLabels: Record<ClinicalLibraryReviewStatus, string> = {
  pending: "Revisão pendente",
  approved: "Revisão humana registrada",
  limited: "Uso limitado",
};

const statusOptions: ReadonlyArray<readonly [ClinicalLibraryReviewStatus, string]> = [
  ["pending", "Pendente"],
  ["approved", "Aprovado (com revisão humana)"],
  ["limited", "Limitado / divergência registrada"],
];

export function ClinicalReviewSection({
  hub,
  canWrite,
  itemKind,
  itemId,
  currentVersion,
  variantId,
  consultativeOnly = false,
  embedded = false,
  defaultSourceReference,
  defaultAssociatedCalculatorId,
}: {
  hub: Hub;
  canWrite: boolean;
  itemKind: ClinicalLibraryItemKind;
  itemId: string;
  currentVersion: string;
  variantId?: string | undefined;
  consultativeOnly?: boolean;
  embedded?: boolean;
  defaultSourceReference?: string | undefined;
  defaultAssociatedCalculatorId?: string | undefined;
}) {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const queryKey = ["clinical-reviews", hub.origin, itemKind, itemId] as const;
  const reviews = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      hub.request(
        `/api/library/clinical-reviews?itemKind=${encodeURIComponent(itemKind)}&itemId=${encodeURIComponent(itemId)}`,
        reviewListSchema,
        { signal },
      ),
  });

  const resolved = resolveVersionedLibraryReview(reviews.data?.reviews ?? [], {
    itemKind,
    itemId,
    currentVersion,
    variantId,
  });

  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<ClinicalLibraryReviewStatus>("pending");
  const [confirmed, setConfirmed] = useState<"yes" | "no">("no");
  const [divergenceReason, setDivergenceReason] = useState("");
  const [associatedCalculatorId, setAssociatedCalculatorId] = useState(
    defaultAssociatedCalculatorId ?? "",
  );
  const [sourceCheckedAt, setSourceCheckedAt] = useState("");
  const [sourceReference, setSourceReference] = useState(defaultSourceReference ?? "");
  const [validUntil, setValidUntil] = useState("");
  const [notes, setNotes] = useState("");

  const save = useMutation({
    mutationFn: async () => {
      const humanReviewConfirmed = status !== "pending" && confirmed === "yes";
      if (status === "approved" && !humanReviewConfirmed) {
        throw new Error("Confirme explicitamente a revisão clínica humana desta versão.");
      }
      if (status === "limited" && !divergenceReason.trim()) {
        throw new Error("Informe o motivo da divergência ou limitação.");
      }
      if (
        sourceCheckedAt.trim() &&
        validUntil.trim() &&
        validUntil.trim() < sourceCheckedAt.trim()
      ) {
        throw new Error(
          "A data de reavaliação deve ser igual ou posterior à conferência da fonte.",
        );
      }
      const trimmedCalc = associatedCalculatorId.trim();
      const associatedCalc = trimmedCalc ? getCalculator(trimmedCalc) : undefined;
      if (trimmedCalc && !associatedCalc) {
        throw new Error("Calculadora associada não encontrada no MedCalc.");
      }
      const existingAssociated = resolved.currentReview?.associatedCalculation;
      const preservedVerificationStatus =
        associatedCalc && existingAssociated?.calculatorId === associatedCalc.id
          ? existingAssociated.verificationStatus
          : undefined;
      return hub.request("/api/library/clinical-reviews", reviewSingleSchema, {
        method: "POST",
        body: {
          itemKind,
          itemId,
          itemVersion: currentVersion,
          ...(variantId ? { variantId } : {}),
          status,
          humanReviewConfirmed,
          ...(divergenceReason.trim() ? { divergenceReason: divergenceReason.trim() } : {}),
          ...(associatedCalc
            ? {
                associatedCalculation: {
                  calculatorId: associatedCalc.id,
                  calculatorVersion: associatedCalc.version,
                  ...(preservedVerificationStatus !== undefined
                    ? { verificationStatus: preservedVerificationStatus }
                    : {}),
                },
              }
            : {}),
          ...(sourceCheckedAt.trim() ? { sourceCheckedAt: sourceCheckedAt.trim() } : {}),
          ...(sourceReference.trim() ? { sourceReference: sourceReference.trim() } : {}),
          ...(validUntil.trim() ? { validUntil: validUntil.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      });
    },
    onSuccess: async () => {
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  const openEditor = () => {
    const current = resolved.currentReview;
    setStatus(current?.status ?? "pending");
    setConfirmed(current?.humanReviewConfirmed ? "yes" : "no");
    setDivergenceReason(current?.divergenceReason ?? "");
    setAssociatedCalculatorId(
      current?.associatedCalculation?.calculatorId ?? defaultAssociatedCalculatorId ?? "",
    );
    setSourceCheckedAt(current?.temporalProvenance.sourceCheckedAt ?? "");
    setSourceReference(current?.temporalProvenance.sourceReference ?? defaultSourceReference ?? "");
    setValidUntil(current?.temporalProvenance.validUntil ?? "");
    setNotes(current?.notes ?? "");
    save.reset();
    setOpen(true);
  };

  const reviewContent = (
    <>
      {consultativeOnly ? (
        <Message>
          Referência consultiva: permanece inelegível para emissão automática mesmo após revisão
          local.
        </Message>
      ) : null}
      {reviews.isPending ? (
        <Skeleton format="detail" />
      ) : reviews.error ? (
        <>
          <Message error>{reviews.error.message}</Message>
          <Action secondary label="Tentar novamente" onPress={() => void reviews.refetch()} />
        </>
      ) : (
        <>
          {resolved.effectiveStatus === "approved" ? (
            <Message strong>{statusLabels[resolved.effectiveStatus]}</Message>
          ) : (
            <Badge tone={resolved.effectiveStatus === "limited" ? "red" : "amber"}>
              {statusLabels[resolved.effectiveStatus]}
            </Badge>
          )}
          {resolved.currentReview ? (
            <>
              <Message>{`Revisão humana confirmada: ${resolved.humanReviewConfirmed ? "Sim" : "Não"} · ${new Date(resolved.currentReview.temporalProvenance.reviewedAt).toLocaleString("pt-BR")} (${resolved.currentReview.reviewedByName})`}</Message>
              {resolved.currentReview.divergenceReason ? (
                <Message>{`Motivo: ${resolved.currentReview.divergenceReason}`}</Message>
              ) : null}
              {resolved.currentReview.associatedCalculation ? (
                <Message>{`Cálculo associado: ${resolved.currentReview.associatedCalculation.calculatorId} v${resolved.currentReview.associatedCalculation.calculatorVersion}`}</Message>
              ) : null}
              {resolved.currentReview.temporalProvenance.sourceCheckedAt ? (
                <Message>{`Conferência da fonte: ${resolved.currentReview.temporalProvenance.sourceCheckedAt}`}</Message>
              ) : null}
              {resolved.currentReview.temporalProvenance.validUntil ? (
                <Message>{`Reavaliar até: ${resolved.currentReview.temporalProvenance.validUntil}`}</Message>
              ) : null}
            </>
          ) : (
            <Message muted>Sem ato de revisão clínica humana registrado para esta versão.</Message>
          )}
          {resolved.priorVersions.length > 0 ? (
            <Section
              title={`Versões anteriores preservadas (${resolved.priorVersions.length})`}
              subtle
            >
              {resolved.priorVersions.map((prior) => (
                <Message key={prior.id}>
                  {`v${prior.itemVersion} · ${statusLabels[prior.status]} · ${new Date(prior.temporalProvenance.reviewedAt).toLocaleString("pt-BR")} (${prior.reviewedByName})${prior.divergenceReason ? ` — ${prior.divergenceReason}` : ""}`}
                </Message>
              ))}
            </Section>
          ) : null}
          {canWrite ? (
            <Action
              secondary
              label={resolved.currentReview ? "Atualizar revisão da versão" : "Registrar revisão"}
              onPress={openEditor}
            />
          ) : null}
        </>
      )}
      {open ? (
        <Dialog title={`Revisão clínica · v${currentVersion}`} onClose={() => setOpen(false)}>
          <SelectField
            label="Estado da revisão"
            value={status}
            options={statusOptions}
            onChange={(next) => {
              setStatus(next);
              if (next === "pending") setConfirmed("no");
            }}
          />
          {status !== "pending" ? (
            <Choices
              label="Confirmo revisão clínica humana desta versão"
              values={[
                ["no", "Não confirmada"],
                ["yes", "Sim, revisão humana realizada"],
              ]}
              value={confirmed}
              change={(next) => setConfirmed(next === "yes" ? "yes" : "no")}
            />
          ) : null}
          <Field
            label={
              status === "limited"
                ? "Motivo da divergência ou limitação (obrigatório)"
                : "Motivo da divergência ou limitação (opcional)"
            }
            value={divergenceReason}
            onChangeText={setDivergenceReason}
            multiline
          />
          <SelectField
            label="Cálculo associado (MedCalc, opcional)"
            value={associatedCalculatorId}
            options={calculatorOptions}
            onChange={setAssociatedCalculatorId}
          />
          <DateField
            label="Data da conferência da fonte (opcional)"
            value={sourceCheckedAt}
            onChangeText={setSourceCheckedAt}
          />
          <DateField
            label="Reavaliar até (opcional)"
            value={validUntil}
            onChangeText={setValidUntil}
          />
          <Field
            label="Referência conferida (opcional)"
            value={sourceReference}
            onChangeText={setSourceReference}
            multiline
          />
          <Field label="Observações (opcional)" value={notes} onChangeText={setNotes} multiline />
          {save.error ? <Message error>{save.error.message}</Message> : null}
          <Action
            label={save.isPending ? "Salvando…" : "Salvar revisão da versão"}
            loading={save.isPending}
            onPress={() => save.mutate()}
          />
        </Dialog>
      ) : null}
    </>
  );

  if (embedded) {
    return (
      <View style={styles.embedded}>
        <Divider />
        <Text accessibilityRole="header" style={[styles.embeddedHeading, { color: colors.text }]}>
          {`Revisão clínica · v${currentVersion}`}
        </Text>
        {reviewContent}
      </View>
    );
  }

  return <Section title={`Revisão clínica · v${currentVersion}`}>{reviewContent}</Section>;
}

const styles = StyleSheet.create({
  embedded: { gap: 10, paddingTop: 4 },
  embeddedHeading: { fontSize: 15, fontWeight: "700" },
});
