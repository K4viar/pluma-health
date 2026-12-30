import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import { ScheduleReviewField, useScheduleReview } from "../agenda/schedule-review";
import { scoreFieldLabel } from "@pluma/medcalc-ui/score-card-fields.tsx";
import type { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { useMutation } from "@tanstack/react-query";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  ActivityIcon,
  Button,
  Field,
  LoadingNotice,
  Textarea,
} from "../../components/ui/primitives";
import { useDialogFocus } from "../../components/use-dialog-focus";
import { createAppointment, createPatientSafetyEntry, createVitalSigns } from "../../lib/api";
import { useAbortableRequest } from "../../lib/use-abortable-request";
import { parseOmniInput } from "../../lib/omni-input";
import type { OmniCommand } from "../../lib/omni-input";
import type { Patient } from "./types";
import { formatCpf, formatDate } from "./helpers";
import { CalculatorChoices } from "./encounter-calculators";
import { useChartCommitGuard } from "./chart-commit-guard";
import { getAccessEpoch } from "../../lib/access-scope";

class OmniContextChanged extends Error {
  constructor() {
    super("O contexto do atendimento mudou. Confira o prontuário e abra o Omni novamente.");
  }
}

export function OmniDialog({
  patient,
  consultationId = null,
  onClose,
  onCommitted,
  onCalculate,
}: {
  patient: Patient;
  consultationId?: string | null;
  onClose: () => void;
  onCommitted: () => Promise<void>;
  onCalculate?:
    | ((calculatorId: string, signal: AbortSignal) => Promise<readonly ScoreProposalCard[]>)
    | undefined;
}) {
  const assertChart = useChartCommitGuard();
  const [reviewedChart] = useState(() => assertChart);
  const accessEpoch = getAccessEpoch();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const live = () => mounted.current && accessEpoch !== null && accessEpoch === getAccessEpoch();
  const assertCurrent = () => {
    if (!live()) throw new OmniContextChanged();
    try {
      reviewedChart({ patientId: patient.id, consultationId });
    } catch {
      throw new OmniContextChanged();
    }
  };
  const [text, setText] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const parsed = useMemo(() => parseOmniInput(text), [text]);
  const booking = parsed.ok && parsed.command.type === "returnVisit" ? parsed.command.input : null;
  const review = useScheduleReview(
    { startsAt: booking?.startsAt ?? "", durationMinutes: booking?.durationMinutes ?? 30 },
    booking !== null,
  );
  const calculatorTerm = /^calcular(?:\s+(.*))?$/iu.exec(text.trim());
  const request = useAbortableRequest();
  const [cancelled, setCancelled] = useState(false);
  const calculation = useMutation({
    mutationFn: async ({ calculatorId, signal }: { calculatorId: string; signal: AbortSignal }) => {
      assertCurrent();
      if (!onCalculate) throw new Error("Abra a consulta ativa para calcular.");
      const proposals = await onCalculate(calculatorId, signal);
      assertCurrent();
      return proposals;
    },
  });
  const lastSubmission = useRef<{ intent: string; requestId: string } | null>(null);
  const commitMutation = useMutation({
    mutationFn: async ({ command, requestId }: { command: OmniCommand; requestId: string }) => {
      assertCurrent();
      if (command.type === "vitals") {
        await createVitalSigns({
          ...command.input,
          requestId,
          patientId: patient.id,
          consultationId,
        });
        return;
      }
      if (command.type === "safety") {
        await createPatientSafetyEntry({
          ...command.input,
          requestId,
          patientId: patient.id,
        });
        return;
      }
      await createAppointment({
        ...command.input,
        requestId,
        patientId: patient.id,
        patientName: patient.fullName,
      });
    },
    onError: () => {
      if (!booking || !live()) return;
      try {
        assertCurrent();
      } catch {
        return;
      }
      void review.refresh();
    },
    onSuccess: async () => {
      if (!live()) return;
      await onCommitted();
      if (live()) onClose();
    },
  });
  useDialogFocus(dialogRef, onClose, !commitMutation.isPending && !calculation.isPending);

  return (
    <dialog
      ref={dialogRef}
      className="m-auto w-[calc(100%-2rem)] border border-clinical-border text-clinical-text backdrop:bg-clinical-bg/75 max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-lg bg-clinical-surface-elevated p-5 shadow-xl"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 id={titleId} tabIndex={-1} className="text-lg font-semibold text-clinical-text">
            Omni local
          </h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Pré-visualize comandos antes de criar registros no prontuário.
          </p>
        </div>
        <Button
          variant="ghost"
          disabled={commitMutation.isPending || calculation.isPending}
          onClick={onClose}
          aria-label="Fechar Omni"
        >
          <X size={16} />
        </Button>
      </div>
      <Field label="Comando">
        <Textarea
          data-dialog-initial-focus
          className="min-h-20"
          disabled={commitMutation.isPending || calculation.isPending}
          value={text}
          placeholder="calcular CURB-65 · pa 120/80 fc 78"
          onChange={(event) => {
            setText(event.target.value);
            setCancelled(false);
            calculation.reset();
          }}
        />
      </Field>
      <div className="mt-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
        <strong>Paciente: {patient.fullName}</strong>
        <p>
          Nascimento {formatDate(patient.dateOfBirth)} · CPF {formatCpf(patient.documentId)}
        </p>
      </div>
      <div className="mt-4 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3">
        {calculatorTerm ? (
          <div className="grid gap-2">
            <strong>Calcular com IA a partir da consulta</strong>
            {!onCalculate ? (
              <p>Abra a consulta ativa para usar este comando.</p>
            ) : (
              <CalculatorChoices
                query={calculatorTerm[1] ?? ""}
                disabled={calculation.isPending}
                onSelect={(calculatorId) => {
                  setCancelled(false);
                  calculation.mutate({ calculatorId, signal: request.start() });
                }}
              />
            )}
            {calculation.isPending && !cancelled && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-clinical-primary/25 bg-clinical-surface-subtle p-3">
                <LoadingNotice kind="analyze" size={26} className="text-sm text-clinical-text">
                  Calculando com as fontes do atendimento…
                </LoadingNotice>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    request.cancel();
                    setCancelled(true);
                  }}
                >
                  Cancelar cálculo
                </Button>
              </div>
            )}
            {cancelled && <output>Cálculo cancelado.</output>}
            {calculation.error && !cancelled && <p role="alert">{calculation.error.message}</p>}
            {!cancelled &&
              calculation.data?.map((card) => (
                <div key={card.proposalId} className="grid gap-1">
                  <strong>{card.calculatorName}</strong>
                  {card.kind === "computable" ? (
                    <p>
                      {card.scoreDisplay} · {card.interpretation}
                    </p>
                  ) : (
                    <>
                      <p>
                        Dados pendentes:{" "}
                        {card.missingFields.map((field) => scoreFieldLabel(field)).join(", ")}
                      </p>
                      {card.interimUnavailable ? (
                        <p role="alert">
                          Avaliação parcial indisponível. Nenhum total calculado. Revise a segurança
                          clínica diretamente.
                        </p>
                      ) : null}
                      {card.interimInterpretation ? (
                        <div role="alert" className="grid gap-1">
                          <p className="font-medium">Avaliação parcial — sem escore total</p>
                          <p>{card.interimInterpretation.summary}</p>
                          {card.interimInterpretation.warnings?.map((warning) => (
                            <p key={warning.message}>{warning.message}</p>
                          ))}
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              ))}
            {calculation.isSuccess && (
              <p className="text-clinical-muted">
                Revise a proposta no painel de IA. Nada foi gravado no prontuário.
              </p>
            )}
          </div>
        ) : parsed.ok ? (
          <div>
            <div className="text-sm font-semibold text-clinical-text">{parsed.command.label}</div>
            <OmniPreview command={parsed.command} />
            <ScheduleReviewField review={review} />
          </div>
        ) : (
          <p className="text-sm text-clinical-muted">{parsed.message}</p>
        )}
      </div>
      {commitMutation.error ? (
        <p className="mt-3 text-sm text-clinical-danger-ink" role="alert">
          {commitMutation.error instanceof OmniContextChanged
            ? commitMutation.error.message
            : "Não foi possível criar o registro. Os dados foram mantidos para nova tentativa."}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="secondary"
          disabled={commitMutation.isPending || calculation.isPending}
          onClick={onClose}
        >
          Cancelar
        </Button>
        {calculatorTerm ? (
          <Button disabled={calculation.isPending} onClick={onClose}>
            Voltar à consulta
          </Button>
        ) : (
          <Button
            disabled={!parsed.ok || !review.ready || commitMutation.isPending}
            onClick={() => {
              if (parsed.ok) {
                const command =
                  parsed.command.type === "returnVisit" && review.conflictReview
                    ? {
                        ...parsed.command,
                        input: { ...parsed.command.input, conflictReview: review.conflictReview },
                      }
                    : parsed.command;
                const intent = JSON.stringify([
                  patient.id,
                  consultationId,
                  command,
                  command.type === "returnVisit" && patient.fullName,
                ]);
                if (lastSubmission.current?.intent !== intent)
                  lastSubmission.current = { intent, requestId: crypto.randomUUID() };
                commitMutation.mutate({ command, requestId: lastSubmission.current.requestId });
              }
            }}
          >
            {commitMutation.isPending ? (
              <>
                <ActivityIcon kind="process" size={16} className="text-current" />
                <span>Criando...</span>
              </>
            ) : (
              "Confirmar criação"
            )}
          </Button>
        )}
      </div>
    </dialog>
  );
}

function OmniPreview({ command }: { command: OmniCommand }) {
  const rows =
    command.type === "vitals"
      ? [
          ["Pressão arterial", command.input.bloodPressure],
          ["Frequência cardíaca", withUnit(command.input.heartRateBpm, "bpm")],
          ["Frequência respiratória", withUnit(command.input.respiratoryRateBpm ?? null, "irpm")],
          ["Saturação", withUnit(command.input.oxygenSaturationPercent, "%")],
          ["Peso", withUnit(command.input.weightKg, "kg")],
          ["Altura", withUnit(command.input.heightCm, "cm")],
          ["Temperatura", withUnit(command.input.temperatureC, "°C")],
        ]
      : command.type === "safety"
        ? [
            ["Tipo", safetyCategoryLabel(command.input.category)],
            ["Registro", command.input.label],
            ["Detalhes", command.input.details],
            ["Situação", command.input.status === "active" ? "Ativo" : "Resolvido"],
          ]
        : [
            [
              "Data e hora",
              new Date(command.input.startsAt).toLocaleString("pt-BR", {
                timeZone: clinicTimeZone,
              }),
            ],
            ["Duração", `${command.input.durationMinutes} minutos`],
            ["Motivo", command.input.reason],
          ];

  return (
    <dl className="mt-2 grid gap-2 rounded-md bg-clinical-surface p-3 text-sm">
      {rows
        .filter(([, value]) => value !== null && value !== undefined && value !== "")
        .map(([label, value]) => (
          <div key={String(label)} className="grid gap-1 sm:grid-cols-[10rem_1fr]">
            <dt className="font-medium text-clinical-muted">{label}</dt>
            <dd className="text-clinical-text">{String(value)}</dd>
          </div>
        ))}
    </dl>
  );
}

function withUnit(value: number | null, unit: string): string {
  return value === null ? "" : `${value} ${unit}`;
}

function safetyCategoryLabel(category: string): string {
  return (
    {
      allergy: "Alergia",
      alert: "Alerta",
      problem: "Problema",
      medication: "Medicamento em uso",
    }[category] ?? category
  );
}
