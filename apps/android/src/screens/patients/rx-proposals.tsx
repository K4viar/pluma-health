import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { useState } from "react";
import { Action, Field, Message, Section } from "../../ui";
import { keyedContent } from "../../list-content";
import type { PatientPanelProps } from "./types";
import { rxReviewAvailability } from "./rx-review";

export function RxReview({
  props,
  proposal,
  connected,
  mark,
}: {
  props: PatientPanelProps;
  proposal: PrescriptionProposal;
  connected: boolean;
  mark: (path: string) => React.ReactNode;
}) {
  const { hub, patient, canWrite, open } = props;
  const queries = useQueryClient();
  const safety = useQuery({
    queryKey: ["chart", patient.id, "safety"],
    enabled: canWrite,
    queryFn: () => hub.records.listPatientSafetyEntries(patient.id),
  });
  const [selection, setSelection] = useState(() =>
    proposal.medications.map((item) => ({ checked: !item.conditional, quantity: "" })),
  );
  const [warnings, setWarnings] = useState<string[]>();
  const [reason, setReason] = useState("");
  const selected = proposal.medications.flatMap((medication, index) => {
    const entry = selection[index];
    return entry?.checked ? [{ medication, quantity: entry.quantity.trim() }] : [];
  });
  const valid =
    selected.length > 0 &&
    new Set(selected.map(({ medication }) => medication.dcb)).size === selected.length &&
    selected.every(({ quantity }) => quantity.length > 0);
  const { blocked, canReview } = rxReviewAvailability(
    proposal,
    canWrite && safety.isSuccess && connected && valid,
  );
  const loadWarnings = async () => {
    if (!canReview)
      throw new Error("Verifique o atendimento, as quantidades e a segurança clínica.");
    const preview = await hub.prescriptions.previewPrescription({
      patientId: patient.id,
      consultationId: proposal.encounterId,
      outsideEncounterReason: null,
      notes: "",
      medications: selected.map(({ medication, quantity }) => ({
        medicationName: medication.dcb,
        dosage: `${medication.dose.value} ${medication.dose.unit}`,
        route: medication.route,
        frequency: medication.frequency,
        duration: medication.duration,
        instructions: medication.instructions ?? "",
        quantity,
      })),
    });
    if (preview.blocked)
      throw new Error(
        preview.alerts
          .filter(({ severity }) => severity === "blocking")
          .map(({ message }) => message)
          .join(" "),
      );
    return [
      ...new Set([
        ...preview.interactionWarnings,
        ...proposal.alerts
          .filter(({ severity }) => severity === "warning")
          .map(({ message }) => message),
      ]),
    ].toSorted();
  };
  const review = useMutation({ mutationFn: loadWarnings, onSuccess: setWarnings });
  const approve = useMutation({
    mutationFn: async () => {
      if (warnings === undefined || (warnings.length > 0 && reason.trim().length < 5))
        throw new Error("Revise os alertas antes da emissão.");
      const latest = await loadWarnings();
      if (JSON.stringify(latest) !== JSON.stringify(warnings)) {
        setWarnings(latest);
        setReason("");
        throw new Error("Os alertas mudaram. Confira a nova revisão antes de emitir.");
      }
      return hub.clinical.approveRx(proposal.encounterId, {
        proposalId: proposal.proposalId,
        selectedMedications: selected.map(({ medication }) => medication.dcb),
        quantities: selected.map(({ quantity }) => quantity),
        ...(warnings.length > 0 && {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings: warnings,
            reason: reason.trim(),
          },
        }),
      });
    },
    onSuccess: () => queries.invalidateQueries({ queryKey: ["chart", patient.id] }),
  });
  const change = (index: number, patch: Partial<(typeof selection)[number]>) => {
    setSelection((current) =>
      current.map((entry, offset) => (offset === index ? { ...entry, ...patch } : entry)),
    );
    setWarnings(undefined);
    setReason("");
  };
  const busy = review.isPending || approve.isPending;
  return (
    <Section title="Proposta de prescrição">
      {mark("protocolId")}
      {keyedContent(proposal.alerts).map(({ key, value: alert }) => (
        <Message key={key} error={alert.severity !== "info"}>
          {alert.message}
        </Message>
      ))}
      {blocked && <Message error>Emissão bloqueada pelo motor de segurança.</Message>}
      {safety.error && (
        <Action
          label="Recarregar segurança clínica"
          secondary
          onPress={() => {
            void safety.refetch();
          }}
        />
      )}
      {keyedContent(proposal.medications).map(({ key, value: medication }, index) => (
        <Section key={key} title={medication.dcb}>
          {mark("medications." + index)}
          <Message>{`${medication.dose.value} ${medication.dose.unit} · ${medication.route} · ${medication.frequency} · ${medication.duration}`}</Message>
          {medication.conditional && <Message>Medicamento condicional.</Message>}
          {!blocked && canWrite && !approve.data && (
            <>
              <Action
                label={selection[index]?.checked ? "Remover da emissão" : "Incluir na emissão"}
                secondary
                disabled={busy}
                onPress={() => change(index, { checked: !selection[index]?.checked })}
              />
              {selection[index]?.checked && (
                <Field
                  label={`Quantidade de ${medication.dcb}`}
                  maxLength={120}
                  value={selection[index]?.quantity ?? ""}
                  editable={!busy}
                  onChangeText={(quantity) => change(index, { quantity })}
                />
              )}
            </>
          )}
        </Section>
      ))}
      {approve.data ? (
        <Action
          label="Ver receita emitida"
          secondary
          onPress={() => {
            if (approve.data) open({ name: "print", kind: "prescription", id: approve.data.id });
          }}
        />
      ) : (
        !blocked &&
        canWrite && (
          <>
            {warnings === undefined ? (
              <Action
                label="Revisar emissão proposta"
                disabled={!canReview || busy}
                onPress={() => review.mutate()}
              />
            ) : (
              <Section title="Conferir emissão">
                <Message>{patient.fullName}</Message>
                {selected.map(({ medication, quantity }) => (
                  <Message
                    key={medication.dcb}
                  >{`${medication.dcb} · Quantidade: ${quantity}`}</Message>
                ))}
                {warnings.map((warning) => (
                  <Message key={warning} error>
                    {warning}
                  </Message>
                ))}
                {warnings.length > 0 && (
                  <Field
                    label="Justificativa após revisar os alertas"
                    value={reason}
                    editable={!busy}
                    onChangeText={setReason}
                  />
                )}
                <Action
                  label="Confirmar emissão"
                  disabled={!canReview || busy || (warnings.length > 0 && reason.trim().length < 5)}
                  onPress={() => approve.mutate()}
                />
                <Action
                  label="Voltar e corrigir"
                  secondary
                  disabled={busy}
                  onPress={() => {
                    setWarnings(undefined);
                    setReason("");
                  }}
                />
              </Section>
            )}
          </>
        )
      )}
      {review.error && <Message error>{formatUserError(review.error)}</Message>}
      {approve.error && <Message error>{formatUserError(approve.error)}</Message>}
    </Section>
  );
}
