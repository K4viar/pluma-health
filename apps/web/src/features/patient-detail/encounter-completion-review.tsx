import { useId, useRef } from "react";
import { CheckCircle2, CircleAlert, FileCheck2 } from "lucide-react";
import { Badge, Button } from "../../components/ui/primitives";
import { useDialogFocus } from "../../components/use-dialog-focus";

const noSignedDocuments: readonly { id: string; title: string; signatureLabel: string }[] = [];

export function EncounterCompletionReview({
  fields,
  signedDocuments = noSignedDocuments,
  canConfirm,
  recording,
  pending,
  error,
  onClose,
  onEdit,
  onConfirm,
}: {
  fields: readonly { label: string; complete: boolean }[];
  signedDocuments?: readonly { id: string; title: string; signatureLabel: string }[] | undefined;
  canConfirm: boolean;
  recording: boolean;
  pending: boolean;
  error: Error | null;
  onClose: () => void;
  onEdit: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onClose, !pending);
  const hasMissingFields = fields.some(({ complete }) => !complete);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto max-h-[90dvh] w-[min(94vw,34rem)] overflow-hidden rounded-xl border border-clinical-border bg-clinical-surface p-0 text-clinical-text shadow-xl backdrop:bg-black/55"
    >
      <div className="flex max-h-[90dvh] flex-col">
        <header className="shrink-0 border-b border-clinical-border p-4">
          <h2
            id={titleId}
            tabIndex={-1}
            data-dialog-initial-focus
            className="text-lg font-semibold outline-clinical-primary"
          >
            Concluir atendimento
          </h2>
          <p className="mt-1 text-sm text-clinical-muted">
            Revise o registro e os itens vinculados antes de encerrar. Após concluir, você poderá
            certificar a consulta com assinatura digital ICP-Brasil (PAdES).
          </p>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4">
          <ul className="grid gap-2">
            {fields.map(({ label, complete }) => (
              <li
                key={label}
                className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                  complete
                    ? "border-clinical-success/30 bg-clinical-success-surface text-clinical-success-ink"
                    : "border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink"
                }`}
              >
                {complete ? (
                  <CheckCircle2 size={16} aria-hidden="true" />
                ) : (
                  <CircleAlert size={16} aria-hidden="true" />
                )}
                {label}: {complete ? "preenchido" : "pendente"}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm">
            {hasMissingFields
              ? "Preencha os campos pendentes para concluir."
              : "Confirma o encerramento deste atendimento?"}
          </p>
          {signedDocuments.length > 0 ? (
            <div className="mt-3 grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-clinical-text">
                <FileCheck2 size={15} className="text-clinical-success" aria-hidden="true" />
                <span>
                  {signedDocuments.length}{" "}
                  {signedDocuments.length === 1
                    ? "documento disponível para revisão após concluir"
                    : "documentos disponíveis para revisão após concluir"}
                </span>
              </div>
              <ul className="grid gap-1">
                {signedDocuments.map((doc) => (
                  <li key={doc.id} className="flex items-center justify-between gap-2">
                    <span className="font-medium">{doc.title}</span>
                    <Badge tone="slate">Registro de emissão</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {recording && (
            <output className="block text-sm">Encerre a gravação antes de concluir.</output>
          )}
          {error && (
            <p role="alert" className="text-sm text-clinical-danger-ink">
              {error.message}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-clinical-border bg-clinical-surface p-3">
          <Button
            variant="secondary"
            disabled={pending}
            onClick={hasMissingFields ? onEdit : onClose}
          >
            {hasMissingFields ? "Preencher campos pendentes" : "Voltar"}
          </Button>
          <Button disabled={pending || !canConfirm || hasMissingFields} onClick={onConfirm}>
            {pending ? "Concluindo..." : "Confirmar conclusão"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
