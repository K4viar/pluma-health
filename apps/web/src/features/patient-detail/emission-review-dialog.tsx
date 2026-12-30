import { useChartCommitGuard } from "./chart-commit-guard";
import type { SafetyAlert } from "@pluma/contracts/rx/proposal";
import type { ReactNode } from "react";
import { useId, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { ActivityIcon, Button, Field, Textarea } from "../../components/ui/primitives";
import { useDialogFocus } from "../../components/use-dialog-focus";
import { formatCpf, formatDate } from "./helpers";
import type { Patient } from "./types";

const noWarnings: string[] = [];
const noAlerts: readonly SafetyAlert[] = [];

export function EmissionReviewDialog({
  title,
  patient,
  children,
  warnings = noWarnings,
  alerts = noAlerts,
  blocked = false,
  acknowledged = false,
  acknowledgementReason = "",
  decisionLocked = false,
  pending,
  error,
  onAcknowledged,
  onAcknowledgementReason,
  onCancel,
  onConfirm,
  confirmLabel,
}: {
  title: string;
  patient: Patient;
  children: ReactNode;
  warnings?: string[];
  alerts?: readonly SafetyAlert[];
  blocked?: boolean;
  acknowledged?: boolean;
  acknowledgementReason?: string;
  decisionLocked?: boolean;
  pending: boolean;
  error: Error | null;
  onAcknowledged?: (checked: boolean) => void;
  onAcknowledgementReason?: (reason: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel: string;
}) {
  const guard = useChartCommitGuard();
  const [reviewGuard] = useState(() => guard);
  const [contextChanged, setContextChanged] = useState(false);
  const confirm = () => {
    try {
      reviewGuard();
    } catch {
      setContextChanged(true);
      return;
    }
    onConfirm();
  };
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const needsOverride = warnings.length > 0;
  const canConfirm = !needsOverride || (acknowledged && acknowledgementReason.trim().length >= 5);

  useDialogFocus(dialogRef, onCancel, !pending);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-modal="true"
      className="m-auto w-[calc(100%-2rem)] border border-clinical-border text-clinical-text backdrop:bg-clinical-bg/75 max-h-[calc(100dvh-2rem)] max-w-2xl overflow-hidden rounded-lg bg-clinical-surface-elevated p-0 shadow-xl"
      tabIndex={-1}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <header className="shrink-0 border-b border-clinical-border p-4 sm:p-5">
          <h2
            id={titleId}
            tabIndex={-1}
            data-dialog-initial-focus
            className="text-lg font-semibold outline-clinical-primary"
          >
            {title}
          </h2>
          <div className="mt-3 rounded-md border border-clinical-info/35 bg-clinical-info-surface p-3 text-sm text-clinical-info-ink">
            <strong>Paciente: {patient.fullName}</strong>
            <p>
              Nascimento {formatDate(patient.dateOfBirth)} · CPF {formatCpf(patient.documentId)}
            </p>
          </div>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5">
          <div className="grid gap-3 text-sm text-clinical-text">{children}</div>
          {blocked ? (
            <div className="mt-4 rounded-md border border-clinical-border p-3 text-sm text-clinical-danger-ink">
              <strong>Emissão bloqueada</strong>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {alerts.map(({ code, message, reference }) => (
                  <li key={`${code}:${message}`}>
                    {message} <AlertReference reference={reference} message={message} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {!blocked && needsOverride ? (
            <div className="mt-4 grid gap-3 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink">
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle size={18} aria-hidden="true" />
                Alertas que exigem decisão clínica
              </div>
              <ul className="list-disc space-y-1 pl-5">
                {warnings.map((warning) => (
                  <li key={warning}>
                    {warning}{" "}
                    <AlertReference
                      reference={alerts.find(({ message }) => message === warning)?.reference}
                      message={warning}
                    />
                  </li>
                ))}
              </ul>
              <label className="flex items-start gap-2 font-medium">
                <input
                  checked={acknowledged}
                  disabled={decisionLocked || pending}
                  className="mt-1 size-4"
                  type="checkbox"
                  onChange={(event) => onAcknowledged?.(event.target.checked)}
                />
                Revisei os alertas e assumo a decisão clínica de emitir este documento.
              </label>
              <Field label="Motivo da decisão clínica">
                <Textarea
                  value={acknowledgementReason}
                  disabled={decisionLocked || pending}
                  onChange={(event) => onAcknowledgementReason?.(event.target.value)}
                />
              </Field>
            </div>
          ) : null}
          {contextChanged && (
            <p role="alert" className="mt-4 text-sm text-clinical-danger-ink">
              O atendimento mudou. Volte ao formulário e revise novamente.
            </p>
          )}
          {error ? (
            <p className="mt-4 text-sm text-clinical-danger-ink" role="alert">
              {error.message}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-clinical-border bg-clinical-surface-elevated p-3 sm:px-5">
          <Button variant="secondary" disabled={pending} onClick={onCancel}>
            Voltar e corrigir
          </Button>
          {blocked ? null : (
            <Button disabled={!canConfirm || pending || contextChanged} onClick={confirm}>
              {pending ? (
                <>
                  <ActivityIcon kind="process" size={16} className="text-current" />
                  <span>Emitindo...</span>
                </>
              ) : (
                confirmLabel
              )}
            </Button>
          )}
        </div>
      </div>
    </dialog>
  );
}

function AlertReference({
  reference,
  message,
}: {
  reference: string | undefined;
  message: string;
}) {
  return reference ? (
    <a
      className="underline"
      href={reference}
      target="_blank"
      rel="noreferrer"
      aria-label={`Fonte clínica para ${message}`}
    >
      Fonte clínica
    </a>
  ) : null;
}
